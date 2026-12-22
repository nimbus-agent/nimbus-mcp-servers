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
import { registerVantageToolsWith } from "../src/tools.ts";
import { BUDGET, BUDGETS_LAST_PAGE, BUDGETS_PAGE_ONE, TEST_TOKEN } from "./fixtures.ts";

// The budget writes register through the consent kit, which builds them only once the mode is
// set: gateway mode, as the gateway spawns the connector.
beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
});

afterEach(() => {
  resetConnectorModeForTests();
});

/** 2026-12-15T12:00:00Z: inside BUDGET's December period. */
const NOW = Date.UTC(2026, 11, 15, 12);

let tools: CapturedTools;
let http: FetchStub | undefined;

function serve(reply: StubReply): FetchStub {
  http?.restore();
  http = stubFetch(reply);
  return http;
}

function configured(fn: () => Promise<void>, env: Record<string, string | undefined> = {}) {
  return withEnv({ VANTAGE_API_TOKEN: TEST_TOKEN, VANTAGE_WORKSPACE_TOKEN: undefined, ...env }, fn);
}

beforeEach(() => {
  tools = captureTools((server: never) =>
    registerVantageToolsWith(server, { now: () => NOW, sleep: async () => undefined }),
  );
});

afterEach(() => {
  http?.restore();
  http = undefined;
});

describe("vantage_budget_list", () => {
  it("asks for 1000 budgets on page 1 by default and maps them, counting one without a token", async () => {
    const stub = serve(JSON.stringify(BUDGETS_PAGE_ONE));
    let answer: unknown;
    await configured(async () => {
      answer = await tools.callJson("vantage_budget_list", {});
    });
    expect(stub.only.method).toBe("GET");
    expect(stub.only.url).toBe("https://api.vantage.sh/v2/budgets?limit=1000&page=1");
    const page = answer as {
      items: { token: string; limit: number }[];
      nextCursor: string;
      skipped: number;
    };
    expect(page.items.map((b) => [b.token, b.limit])).toEqual([["bdgt_example", 1234.5]]);
    expect(page.nextCursor).toBe("2");
    expect(page.skipped).toBe(1);
  });

  it("sends the cursor as the page, the limit, and VANTAGE_WORKSPACE_TOKEN; no next on the last page", async () => {
    const stub = serve(JSON.stringify(BUDGETS_LAST_PAGE));
    let answer: unknown;
    await configured(
      async () => {
        answer = await tools.callJson("vantage_budget_list", { cursor: "2", limit: 5 });
      },
      { VANTAGE_WORKSPACE_TOKEN: "wrkspc_a b" },
    );
    expect(stub.only.url).toBe(
      "https://api.vantage.sh/v2/budgets?limit=5&page=2&workspace_token=wrkspc_a+b",
    );
    expect((answer as { nextCursor: unknown }).nextCursor).toBeNull();
  });

  it("refuses a cursor that is not a page number before any request", async () => {
    const stub = serve(JSON.stringify(BUDGETS_LAST_PAGE));
    await configured(async () => {
      await expect(
        tools.call("vantage_budget_list", { cursor: "https://evil.example/" }),
      ).rejects.toThrow("cursor must be the nextCursor");
    });
    expect(stub.calls).toHaveLength(0);
  });
});

describe("vantage_budget_get", () => {
  it("asks for the performance series and maps the budget", async () => {
    const stub = serve(JSON.stringify(BUDGET));
    let answer: unknown;
    await configured(async () => {
      answer = await tools.callJson("vantage_budget_get", { budgetToken: "bdgt_example" });
    });
    expect(stub.only.url).toBe(
      "https://api.vantage.sh/v2/budgets/bdgt_example?include_performance=true",
    );
    expect((answer as { actualSpend: number }).actualSpend).toBe(900.25);
  });

  it("refuses a token outside the token alphabet at the schema, before any request", async () => {
    const stub = serve(JSON.stringify(BUDGET));
    await configured(async () => {
      for (const bad of ["a/b", "..", "a?b", "a%2Fb", "a b", ""]) {
        await expect(tools.call("vantage_budget_get", { budgetToken: bad })).rejects.toThrow(
          "a Vantage token",
        );
      }
    });
    expect(stub.calls).toHaveLength(0);
  });

  it("names the missing budget on a 404", async () => {
    serve({ status: 404, body: '{"errors":["Not Found"]}' });
    await configured(async () => {
      await expect(tools.call("vantage_budget_get", { budgetToken: "bdgt_gone" })).rejects.toThrow(
        "no Vantage budget bdgt_gone",
      );
    });
  });

  it("does not read a 500 whose body says 404 as a missing budget", async () => {
    serve({ status: 500, body: "upstream said 404: not here" });
    await configured(async () => {
      await expect(tools.call("vantage_budget_get", { budgetToken: "bdgt_x" })).rejects.toThrow(
        "Vantage 500:",
      );
    });
  });

  it("throws when the reply is not a readable budget", async () => {
    serve("{}");
    await configured(async () => {
      await expect(tools.call("vantage_budget_get", { budgetToken: "bdgt_x" })).rejects.toThrow(
        "Vantage returned no readable budget bdgt_x",
      );
    });
  });
});
