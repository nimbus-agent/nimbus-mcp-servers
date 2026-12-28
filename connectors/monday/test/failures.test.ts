import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  type CapturedTools,
  captureTools,
  type FetchStub,
  type RecordedRequest,
  type StubReply,
  withEnv,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { registerMondayTools } from "../src/tools.ts";
import { data, ENV, errors, monday, sent, serve, TOKEN } from "./fake-monday.ts";

let tools: CapturedTools;
let http: FetchStub | undefined;

beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
  tools = captureTools(registerMondayTools);
});

afterEach(() => {
  http?.restore();
  http = undefined;
  resetConnectorModeForTests();
});

/** The message a call rejects with. */
async function failure(name: string, args: Record<string, unknown>): Promise<string> {
  try {
    await withEnv(ENV, () => tools.call(name, args));
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  throw new Error(`${name} did not fail`);
}

const read = () => failure("monday_board_list", {});
const comment = () => failure("monday_comment_add", { itemId: "555", body: "hello" });

const CREATED = data({ create_update: { id: "1" } });

/** Fails to connect `times` times, then answers. */
function dropped(times: number, then: StubReply) {
  let left = times;
  return (_: RecordedRequest): StubReply => {
    if (left-- > 0) throw new TypeError("socket closed");
    return then;
  };
}

const keys = (stub: FetchStub) => stub.calls.map((c) => c.headers["idempotency-key"] ?? "");

describe("a reply that is a failure", () => {
  it("fails a 200 that carries errors, partial data included", async () => {
    const error = { message: "Photo unavailable.", extensions: { code: "ASSET_UNAVAILABLE" } };
    http = serve(JSON.stringify({ data: { boards: [] }, errors: [error] }));
    expect(await read()).toBe("monday.com 200: Photo unavailable. (ASSET_UNAVAILABLE)");
  });

  it("says when to try again, from the body or the Retry-After header", async () => {
    const error = {
      message: "Complexity budget exhausted",
      extensions: { code: "COMPLEXITY_BUDGET_EXHAUSTED", retry_in_seconds: 12 },
    };
    http = serve({ status: 429, body: errors([error]) });
    expect(await read()).toEndWith("(COMPLEXITY_BUDGET_EXHAUSTED); try again in 12 s");
    http.restore();
    http = serve({ status: 429, body: "slow down", headers: { "retry-after": "30" } });
    expect(await read()).toBe("monday.com 429: slow down; try again in 30 s");
  });

  it("says when the daily limit resets", async () => {
    const error = { message: "Daily limit", extensions: { code: "DAILY_LIMIT_EXCEEDED" } };
    http = serve({ status: 429, body: errors([error]) });
    expect(await read()).toContain("resets at midnight UTC");
  });

  it("shows an error_message that is not text as its JSON", async () => {
    const message = { code: "DAILY_LIMIT_EXCEEDED", detail: TOKEN };
    http = serve({ status: 429, body: JSON.stringify({ error_message: message }) });
    expect(await read()).toBe(
      'monday.com 429: {"code":"DAILY_LIMIT_EXCEEDED","detail":"[redacted]"}; the account\'s daily call limit resets at midnight UTC',
    );
    for (const [sentAs, shown] of [
      ["Not Authenticated", "Not Authenticated"],
      [["a", "b"], '["a","b"]'],
      [404, "404"],
    ] as const) {
      http.restore();
      http = serve({ status: 401, body: JSON.stringify({ error_message: sentAs }) });
      expect(await read()).toBe(`monday.com 401: ${shown}`);
    }
    http.restore();
    http = serve({ status: 401, body: '{"error_message":1e400}' });
    expect(await read()).toBe("monday.com 401: Infinity");
  });

  it("fails a reply with no data", async () => {
    http = serve("<html>sign in</html>");
    expect(await read()).toBe("monday.com: malformed response");
  });

  it("says a reply was cut off, and that a change may then have been made", async () => {
    const original = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        new ReadableStream({
          start: (controller) => controller.error(new Error(`reset after ${TOKEN}`)),
        }),
      )) as unknown as typeof globalThis.fetch;
    try {
      expect(await read()).toBe("monday.com: the reply was cut off (reset after [redacted])");
      expect(await comment()).toBe(
        "monday.com: the reply was cut off (reset after [redacted]); the change may have been applied, read the item back before calling again",
      );
    } finally {
      globalThis.fetch = original;
    }
  });

  it("never repeats the token monday echoes", async () => {
    http = serve(errors([{ message: `bad token ${TOKEN}` }]));
    expect(await read()).toBe("monday.com 200: bad token [redacted]");
    http.restore();
    // Across the cut: half a token must not be left at the end.
    http = serve({ status: 403, body: `${"x".repeat(590)}${TOKEN}` });
    const cut = await read();
    expect(cut).toContain("[redacted]");
    expect(cut).not.toContain(TOKEN.slice(0, 8));
    http.restore();
    http = serve(dropped(9, CREATED));
    expect(await comment()).not.toContain(TOKEN);
  });

  it("does not follow a redirect", async () => {
    http = serve({ status: 302, headers: { location: "https://elsewhere.test/v2" } });
    expect(await read()).toContain("redirect");
    expect(http.calls).toHaveLength(1);
  });

  it("does not send a read again", async () => {
    http = serve(dropped(1, data({ boards: [] })));
    expect(await read()).toBe("monday.com: no reply (socket closed)");
    expect(http.calls).toHaveLength(1);
  });
});

describe("a write and its Idempotency-Key", () => {
  it("sends one key, new for every call", async () => {
    http = serve(CREATED);
    const args = { itemId: "555", body: "hello" };
    await withEnv(ENV, async () => {
      await tools.call("monday_comment_add", args);
      await tools.call("monday_comment_add", args);
    });
    const [first, second] = keys(http);
    expect(first).toMatch(/^[0-9a-f-]{36}$/);
    expect(second).not.toBe(first);
  });

  it("never sends a create or a comment twice: the key does not always stop a second one", async () => {
    http = serve(dropped(1, CREATED));
    expect(await comment()).toContain("the change may have been applied");
    expect(http.calls).toHaveLength(1);
    http.restore();
    http = serve(dropped(1, CREATED));
    const create = await failure("monday_item_create", { boardId: "42", name: "New" });
    expect(create).toContain("the change may have been applied");
    expect(http.calls).toHaveLength(1);
  });

  /** Renames item 555; the first `lost` sends get no reply, then `then` answers. */
  function rename(lost: number, then: StubReply) {
    http = serve(monday(dropped(lost, then)));
    return { itemId: "555", columnId: "name", value: "New" };
  }
  const changes = () => (http?.calls ?? []).filter((c) => sent(c).query.includes("mutation"));

  it("sends a column write once more, under the same key, when no reply came", async () => {
    const renamed = data({ change_simple_column_value: { id: "555", name: "New" } });
    const args = rename(1, renamed);
    const got = await withEnv(ENV, () => tools.callJson("monday_item_update", args));
    expect(got).toMatchObject({ confirmed: true });
    const [first, second] = changes();
    expect(changes()).toHaveLength(2);
    expect(second?.headers["idempotency-key"]).toBe(first?.headers["idempotency-key"] ?? "none");
    expect(second?.body).toBe(first?.body);
  });

  it.each([
    ["silence", 9, CREATED],
    ["a conflict", 1, { status: 409, body: errors([{ message: "In progress" }]) }],
    ["a rate limit", 1, { status: 429, body: errors([{ message: "Slow down" }]) }],
  ] as const)(
    "after %s on the second send, the change may still have been made",
    async (_, lost, then) => {
      const args = rename(lost, then);
      expect(await failure("monday_item_update", args)).toContain("may have been applied");
      expect(changes()).toHaveLength(2);
    },
  );

  it("never sends again after an error reply", async () => {
    for (const [status, outcome] of [
      [400, "was not applied"],
      [429, "was not applied"],
      [500, "may have been applied"],
    ] as const) {
      http?.restore();
      http = serve({ status, body: errors([{ message: "no" }]) });
      expect(await comment()).toContain(outcome);
      expect(http.calls).toHaveLength(1);
    }
  });

  it("reads errors inside a 200: refused outright, or partly carried out", async () => {
    const error = { message: "Invalid item", extensions: { code: "ResourceNotFoundException" } };
    http = serve(JSON.stringify({ data: { create_update: null }, errors: [error] }));
    expect(await comment()).toContain(
      "Invalid item (ResourceNotFoundException); the change was not",
    );
    http.restore();
    http = serve(JSON.stringify({ data: { create_update: { id: "1" } }, errors: [error] }));
    expect(await comment()).toContain("the change may have been applied");
  });

  it("does not claim success for a reply that shows no change", async () => {
    http = serve(data({ create_update: null }));
    expect(await comment()).toContain("the change may have been applied");
  });
});
