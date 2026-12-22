import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  type CapturedTools,
  captureTools,
  type FetchStub,
  type RecordedRequest,
  type StubReply,
  stubFetch,
  withEnv,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { registerKubecostTools } from "../src/tools.ts";
import { BUDGET, budgets, KUBECOST_BASE, SECRETS, WEEKLY_BUDGET } from "./fixtures.ts";

// The budget writes register through the consent kit, which builds them only once the mode is
// set: gateway mode, as the gateway spawns the connector.
beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
});

afterEach(() => {
  resetConnectorModeForTests();
});

let tools: CapturedTools;
let http: FetchStub | undefined;

function serve(reply: StubReply | ((req: RecordedRequest) => StubReply | undefined)): FetchStub {
  http?.restore();
  http = stubFetch(reply);
  return http;
}

function configured<T>(fn: () => Promise<T>, env: Record<string, string | undefined> = {}) {
  return withEnv({ KUBECOST_URL: KUBECOST_BASE, KUBECOST_TOKEN: undefined, ...env }, fn);
}

beforeEach(() => {
  tools = captureTools((server: never) => registerKubecostTools(server));
});

afterEach(() => {
  http?.restore();
  http = undefined;
});

interface Page {
  items: { id: string }[];
  nextCursor: string | null;
  skipped: number;
}

describe("kubecost_budget_list", () => {
  it("sends one GET to /model/budgets and maps every readable budget, counting the rest", async () => {
    const stub = serve(JSON.stringify(budgets(BUDGET, { name: "no id" }, WEEKLY_BUDGET)));
    const page = (await configured(() => tools.callJson("kubecost_budget_list", {}))) as Page;
    expect(`${stub.only.method} ${stub.only.url}`).toBe(`GET ${KUBECOST_BASE}/model/budgets`);
    expect(page.items.map((b) => b.id)).toEqual(["bdg_1", "bdg_2"]);
    expect(page.skipped).toBe(1);
    expect(page.nextCursor).toBeNull();
    const text = JSON.stringify(page);
    for (const secret of SECRETS) expect(text).not.toContain(secret);
  });

  it("keeps a path prefix in the base URL", async () => {
    const stub = serve(JSON.stringify(budgets()));
    await configured(() => tools.callJson("kubecost_budget_list", {}), {
      KUBECOST_URL: "https://kc.example.com/kubecost/",
    });
    expect(stub.only.url).toBe("https://kc.example.com/kubecost/model/budgets");
  });

  it("pages with limit and a decimal-offset cursor", async () => {
    serve(JSON.stringify(budgets(BUDGET, WEEKLY_BUDGET, { ...BUDGET, id: "bdg_3" })));
    const first = (await configured(() =>
      tools.callJson("kubecost_budget_list", { limit: 2 }),
    )) as Page;
    expect(first.items.map((b) => b.id)).toEqual(["bdg_1", "bdg_2"]);
    expect(first.nextCursor).toBe("2");
    const second = (await configured(() =>
      tools.callJson("kubecost_budget_list", { limit: 2, cursor: first.nextCursor }),
    )) as Page;
    expect(second.items.map((b) => b.id)).toEqual(["bdg_3"]);
    expect(second.nextCursor).toBeNull();
  });

  it("refuses a cursor that is not a page offset, before any request", async () => {
    const stub = serve(JSON.stringify(budgets()));
    await expect(
      configured(() => tools.call("kubecost_budget_list", { cursor: "abc" })),
    ).rejects.toThrow("cursor must be the nextCursor of a previous page");
    expect(stub.calls).toHaveLength(0);
  });

  it("reads data: null as no budgets", async () => {
    serve(JSON.stringify({ code: 200, data: null }));
    const page = (await configured(() => tools.callJson("kubecost_budget_list", {}))) as Page;
    expect(page).toEqual({ items: [], nextCursor: null, skipped: 0 });
  });

  it("is an error when HTTP 200 carries a failing code", async () => {
    serve(JSON.stringify({ code: 500, message: "boom" }));
    await expect(configured(() => tools.call("kubecost_budget_list", {}))).rejects.toThrow(
      "Kubecost 500: boom",
    );
  });

  it("is an error when the reply has no data array", async () => {
    serve(JSON.stringify({ code: 200 }));
    await expect(configured(() => tools.call("kubecost_budget_list", {}))).rejects.toThrow(
      "Kubecost returned no budget list",
    );
  });

  it("names a missing budget API on an HTTP 404", async () => {
    serve({ status: 404, body: "404 page not found" });
    await expect(configured(() => tools.call("kubecost_budget_list", {}))).rejects.toThrow(
      "this Kubecost has no budget API (404 on /model/budgets)",
    );
  });

  it("sends the bearer token when one is set", async () => {
    const stub = serve(JSON.stringify(budgets()));
    await configured(() => tools.callJson("kubecost_budget_list", {}), {
      KUBECOST_URL: "https://kc.example.com",
      KUBECOST_TOKEN: "tok_123",
    });
    expect(stub.only.headers["authorization"]).toBe("Bearer tok_123");
  });
});

describe("kubecost_budget_get", () => {
  it("returns the budget with that id", async () => {
    serve(JSON.stringify(budgets(BUDGET, WEEKLY_BUDGET)));
    const answer = (await configured(() =>
      tools.callJson("kubecost_budget_get", { budgetId: "bdg_2" }),
    )) as { id: string; name: string };
    expect(answer).toMatchObject({ id: "bdg_2", name: "weekly-rule", period: "weekly" });
  });

  it("says so when no budget has that id", async () => {
    serve(JSON.stringify(budgets(BUDGET)));
    await expect(
      configured(() => tools.call("kubecost_budget_get", { budgetId: "bdg_9" })),
    ).rejects.toThrow("no Kubecost budget bdg_9");
  });

  it("refuses an id that is not an id, before any request", async () => {
    const stub = serve(JSON.stringify(budgets(BUDGET)));
    await expect(
      configured(() => tools.call("kubecost_budget_get", { budgetId: "a&id=b" })),
    ).rejects.toThrow(
      "a Kubecost budget id: letters, digits, '_' and '-' only, 1 to 128 characters",
    );
    expect(stub.calls).toHaveLength(0);
  });
});
