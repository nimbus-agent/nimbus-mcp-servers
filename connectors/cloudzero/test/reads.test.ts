import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  type CapturedTools,
  captureTools,
  type FetchStub,
  type StubReply,
  stubFetch,
  withEnv,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { registerCloudzeroToolsWith } from "../src/tools.ts";
import { API_KEY, BASE, DIMENSIONS, SECRETS, VIEW, views } from "./fixtures.ts";

// The writes register through the consent kit, which builds them only once the mode is set.
beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
});

afterEach(() => {
  resetConnectorModeForTests();
});

let http: FetchStub | undefined;

afterEach(() => {
  http?.restore();
  http = undefined;
});

function serve(reply: StubReply | ((url: string) => StubReply | undefined)): FetchStub {
  http = stubFetch(typeof reply === "function" ? (req) => reply(req.url) : reply);
  return http;
}

let tools: CapturedTools;

beforeEach(() => {
  tools = captureTools((server: never) => registerCloudzeroToolsWith(server, {}));
});

function configured<T>(fn: () => Promise<T>, env: Record<string, string | undefined> = {}) {
  return withEnv({ CLOUDZERO_API_KEY: API_KEY, CLOUDZERO_TEST_KEY: undefined, ...env }, fn);
}

describe("cloudzero_dimension_list", () => {
  it("sends the raw key, with no Bearer prefix, and lists the dimensions", async () => {
    const stub = serve(JSON.stringify(DIMENSIONS));
    const answer = await configured(() => tools.callJson("cloudzero_dimension_list", {}));
    expect(stub.only.url).toBe(`${BASE}/v2/billing/dimensions`);
    expect(stub.only.headers["authorization"]).toBe(API_KEY);
    expect(answer).toEqual({ items: DIMENSIONS.dimensions });
  });

  it("sends include_hidden when asked", async () => {
    const stub = serve(JSON.stringify(DIMENSIONS));
    await configured(() => tools.callJson("cloudzero_dimension_list", { includeHidden: true }));
    expect(stub.only.url).toBe(`${BASE}/v2/billing/dimensions?include_hidden=true`);
  });

  it("never sends the test key: billing documents no test mode", async () => {
    const stub = serve(JSON.stringify(DIMENSIONS));
    const answer = await configured(() => tools.callJson("cloudzero_dimension_list", {}), {
      CLOUDZERO_TEST_KEY: "t1",
    });
    expect(stub.only.headers["cloudzero-test-key"]).toBeUndefined();
    expect(answer).not.toHaveProperty("testMode");
  });
});

describe("cloudzero_view_list", () => {
  it("pages with limit and a once-encoded cursor, and shows no recipient", async () => {
    const stub = serve(
      JSON.stringify({ ...views(VIEW), pagination: { cursor: { next_cursor: "abc+/=" } } }),
    );
    const answer = await configured(() =>
      tools.callJson("cloudzero_view_list", { limit: 5, cursor: "c+/=1" }),
    );
    const url = new URL(stub.only.url);
    expect(url.origin + url.pathname).toBe(`${BASE}/v2/views`);
    expect(url.searchParams.get("limit")).toBe("5");
    expect(url.searchParams.get("cursor")).toBe("c+/=1");
    expect(answer).toMatchObject({ items: [{ id: "v_1" }], nextCursor: "abc+/=", skipped: 0 });
    const text = JSON.stringify(answer);
    for (const secret of SECRETS) expect(text).not.toContain(secret);
  });

  it("counts a view it cannot read in skipped", async () => {
    serve(JSON.stringify(views(VIEW, { name: "no id" })));
    const answer = await configured(() => tools.callJson("cloudzero_view_list", {}));
    expect(answer).toMatchObject({ skipped: 1 });
  });

  it("drops a next cursor that is not printable ASCII rather than hand it on", async () => {
    serve(
      JSON.stringify({ ...views(VIEW), pagination: { cursor: { next_cursor: "bad cursor" } } }),
    );
    const answer = await configured(() => tools.callJson("cloudzero_view_list", {}));
    expect(answer).toMatchObject({ nextCursor: null });
  });

  it("is an error, not a last page, when a next page exists but its cursor cannot be used", async () => {
    serve(
      JSON.stringify({
        ...views(VIEW),
        pagination: { cursor: { next_cursor: "bad cursor", has_next: true } },
      }),
    );
    await expect(configured(() => tools.call("cloudzero_view_list", {}))).rejects.toThrow(
      "CloudZero returned a next page this connector cannot page to",
    );
  });

  it("carries the test key, and says it is in test mode", async () => {
    const stub = serve(JSON.stringify(views(VIEW)));
    const answer = await configured(() => tools.callJson("cloudzero_view_list", {}), {
      CLOUDZERO_TEST_KEY: "t1",
    });
    expect(stub.only.headers["cloudzero-test-key"]).toBe("t1");
    expect(answer).toMatchObject({ testMode: true });
  });

  it("is an error, naming the endpoint and quoting nothing, when the reply has no views", async () => {
    serve(JSON.stringify({ items: [VIEW] }));
    const err = await configured(() => tools.call("cloudzero_view_list", {})).catch(
      (e: unknown) => e,
    );
    expect(String(err)).toContain("/v2/views");
    for (const secret of SECRETS) expect(String(err)).not.toContain(secret);
  });

  it("refuses a cursor with a space or a control character", async () => {
    serve(JSON.stringify(views(VIEW)));
    for (const cursor of ["a b", "a\nb", ""]) {
      await expect(configured(() => tools.call("cloudzero_view_list", { cursor }))).rejects.toThrow(
        "cursor must be the nextCursor of a previous page",
      );
    }
  });
});

describe("cloudzero_view_get", () => {
  it("reads one view by id", async () => {
    const stub = serve(JSON.stringify({ view: VIEW }));
    const answer = await configured(() => tools.callJson("cloudzero_view_get", { viewId: "v_1" }));
    expect(stub.only.url).toBe(`${BASE}/v2/views/v_1`);
    expect(answer).toMatchObject({ id: "v_1", alertRecipients: { emailCount: 2 } });
  });

  it("names the view on a 404", async () => {
    serve({ status: 404, body: JSON.stringify({ error: { message: "not found" } }) });
    await expect(
      configured(() => tools.call("cloudzero_view_get", { viewId: "v_9" })),
    ).rejects.toThrow("no CloudZero view v_9");
  });

  it("refuses a hostile id at the schema", async () => {
    serve(JSON.stringify({ view: VIEW }));
    for (const viewId of ["a/../b", "..", ".", "a?b", "a#b", "a b"]) {
      await expect(configured(() => tools.call("cloudzero_view_get", { viewId }))).rejects.toThrow(
        /a CloudZero id|'\.' and '\.\.'/,
      );
    }
    expect(http?.calls).toHaveLength(0);
  });

  it("refuses without a key, naming the variable, before any request", async () => {
    serve(JSON.stringify({ view: VIEW }));
    await expect(
      withEnv({ CLOUDZERO_API_KEY: undefined }, () =>
        tools.call("cloudzero_view_get", { viewId: "v_1" }),
      ),
    ).rejects.toThrow("CLOUDZERO_API_KEY");
    expect(http?.calls).toHaveLength(0);
  });
});
