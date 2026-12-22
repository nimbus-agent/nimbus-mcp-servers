import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  approvedStandaloneWrite,
  type CapturedTools,
  captureStandaloneTools,
  captureTools,
  type FetchStub,
  type RecordedRequest,
  type StubReply,
  stubFetch,
  withEnv,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { budgetUpdateBody } from "../src/budget.ts";
import { registerCloudzeroTools } from "../src/tools.ts";
import { API_KEY, BASE, BUDGET } from "./fixtures.ts";

const WRITES = ["cloudzero_budget_create", "cloudzero_budget_update", "cloudzero_budget_delete"];
const register = (server: never) => registerCloudzeroTools(server);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const CREATE = {
  name: "Prod monthly",
  viewId: "v_1",
  monthlyLimits: [
    { month: "2027-01", amount: 1000 },
    { month: "2027-02", amount: 1100 },
  ],
  alerts: [
    { percent: 80, enabled: true },
    { percent: 100, enabled: false },
  ],
};

let tools: CapturedTools;
let http: FetchStub | undefined;

function serve(reply: StubReply | ((req: RecordedRequest) => StubReply | undefined)): FetchStub {
  http?.restore();
  http = stubFetch(reply);
  return http;
}

/** `read` for a GET, `write` for anything else. */
function serveWith(
  read: StubReply = JSON.stringify({ budget: BUDGET }),
  write: StubReply = JSON.stringify({ budget: BUDGET }),
): FetchStub {
  return serve((req) => (req.method === "GET" ? read : write));
}

function configured<T>(fn: () => Promise<T>, env: Record<string, string | undefined> = {}) {
  return withEnv({ CLOUDZERO_API_KEY: API_KEY, CLOUDZERO_TEST_KEY: undefined, ...env }, fn);
}

function bodyOf(req: RecordedRequest | undefined): unknown {
  return JSON.parse(req?.body ?? "null");
}

function writeOf(stub: FetchStub): RecordedRequest | undefined {
  return stub.calls.find((c) => c.method !== "GET");
}

beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
  tools = captureTools(register);
});

afterEach(() => {
  resetConnectorModeForTests();
  http?.restore();
  http = undefined;
});

describe("budgetUpdateBody", () => {
  const READ = {
    ...BUDGET,
    planned_limits: {
      monthly: {
        "2027-01-01T00:00:00Z": { amount: "100" },
        "2027-02-01T00:00:00+00:00": { amount: "200" },
        "not-a-date": { amount: "5" },
      },
    },
    alerts: { "080": "N", "100": "Y" },
  };

  it("keeps every stored month verbatim and overrides a given one under its stored key", () => {
    expect(
      budgetUpdateBody(READ, {
        monthlyLimits: [
          { month: "2027-02", amount: 250 },
          { month: "2027-03", amount: 300 },
        ],
      }),
    ).toEqual({
      planned_limits: {
        monthly: {
          "2027-01-01T00:00:00Z": { amount: "100" },
          "2027-02-01T00:00:00+00:00": { amount: "250.00" },
          "not-a-date": { amount: "5" },
          "2027-03-01T00:00:00+00:00": { amount: "300.00" },
        },
      },
    });
  });

  it("keeps every stored alert and overrides a given percent under its stored key", () => {
    expect(
      budgetUpdateBody(READ, {
        alerts: [
          { percent: 80, enabled: true },
          { percent: 50, enabled: false },
        ],
      }),
    ).toEqual({ alerts: { "080": "Y", "100": "Y", "50": "N" } });
  });

  it("sends the name and view as given, and nothing it was not given", () => {
    expect(budgetUpdateBody(READ, { name: "New", viewId: "v_2" })).toEqual({
      name: "New",
      view: { id: "v_2" },
    });
  });
});

describe("cloudzero_budget_create", () => {
  it("posts the budget with string amounts, month keys and Y/N alerts", async () => {
    const stub = serve(JSON.stringify({ budget: BUDGET }));
    const answer = await configured(() => tools.callJson("cloudzero_budget_create", CREATE));
    expect(stub.only.method).toBe("POST");
    expect(stub.only.url).toBe(`${BASE}/v2/budgets`);
    expect(bodyOf(stub.only)).toEqual({
      name: "Prod monthly",
      view: { id: "v_1" },
      planned_limits: {
        monthly: {
          "2027-01-01T00:00:00+00:00": { amount: "1000.00" },
          "2027-02-01T00:00:00+00:00": { amount: "1100.00" },
        },
      },
      alerts: { "80": "Y", "100": "N" },
    });
    expect(stub.only.headers["content-type"]).toContain("application/json");
    expect(stub.only.headers["authorization"]).toBe(API_KEY);
    expect(answer).toMatchObject({ ok: true, budget: { id: "b_1" } });
  });

  it("sends a fresh idempotency key on every write", async () => {
    const stub = serve(JSON.stringify({ budget: BUDGET }));
    await configured(() => tools.callJson("cloudzero_budget_create", CREATE));
    await configured(() => tools.callJson("cloudzero_budget_create", CREATE));
    const keys = stub.calls.map((c) => c.headers["cloudzero-idempotency-key"] ?? "");
    expect(keys[0]).toMatch(UUID);
    expect(keys[1]).toMatch(UUID);
    expect(keys[0]).not.toBe(keys[1]);
  });

  it("answers a null budget when the reply holds none: it was still created", async () => {
    serve("{}");
    expect(await configured(() => tools.callJson("cloudzero_budget_create", CREATE))).toEqual({
      ok: true,
      budget: null,
    });
  });

  it("refuses a month or a percent named twice, before any request", async () => {
    serve(JSON.stringify({ budget: BUDGET }));
    await expect(
      configured(() =>
        tools.call("cloudzero_budget_create", {
          ...CREATE,
          monthlyLimits: [
            { month: "2027-01", amount: 1 },
            { month: "2027-01", amount: 2 },
          ],
        }),
      ),
    ).rejects.toThrow("monthlyLimits names 2027-01 twice");
    await expect(
      configured(() =>
        tools.call("cloudzero_budget_create", {
          ...CREATE,
          alerts: [
            { percent: 80, enabled: true },
            { percent: 80, enabled: false },
          ],
        }),
      ),
    ).rejects.toThrow("alerts names 80% twice");
    expect(http?.calls).toHaveLength(0);
  });

  it("refuses a bad month, a zero amount and an empty name at the schema", async () => {
    serve(JSON.stringify({ budget: BUDGET }));
    for (const bad of [
      { monthlyLimits: [{ month: "2027-13", amount: 1 }] },
      { monthlyLimits: [{ month: "2027-01", amount: 0 }] },
      { monthlyLimits: [{ month: "2027-01", amount: 10.5 }] },
      { monthlyLimits: [] },
      { name: "   " },
    ]) {
      await expect(
        configured(() => tools.call("cloudzero_budget_create", { ...CREATE, ...bad })),
      ).rejects.toThrow(/"monthlyLimits"|"name"/);
    }
    expect(http?.calls).toHaveLength(0);
  });

  it("carries the test key on a write and says it is in test mode", async () => {
    const stub = serve(JSON.stringify({ budget: BUDGET }));
    const answer = await configured(() => tools.callJson("cloudzero_budget_create", CREATE), {
      CLOUDZERO_TEST_KEY: "t1",
    });
    expect(stub.only.headers["cloudzero-test-key"]).toBe("t1");
    expect(answer).toMatchObject({ ok: true, testMode: true });
  });
});

describe("cloudzero_budget_update", () => {
  it("reads the budget, then patches the union of what it read and what it was given", async () => {
    const stub = serveWith();
    const answer = await configured(() =>
      tools.callJson("cloudzero_budget_update", {
        budgetId: "b_1",
        monthlyLimits: [{ month: "2026-12", amount: 1200 }],
      }),
    );
    expect(stub.calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      `GET ${BASE}/v2/budgets/b_1`,
      `PATCH ${BASE}/v2/budgets/b_1`,
    ]);
    expect(bodyOf(writeOf(stub))).toEqual({
      planned_limits: {
        monthly: {
          "2026-12-01T00:00:00+00:00": { amount: "1200.00" },
          "2026-11-01T00:00:00Z": { amount: "900" },
          "2027-01-01T00:00:00+00:00": { amount: "1100.50" },
        },
      },
    });
    expect(writeOf(stub)?.headers["cloudzero-idempotency-key"]).toMatch(UUID);
    expect(answer).toMatchObject({ ok: true, budget: { id: "b_1" } });
  });

  it("refuses when given nothing to change, before any request", async () => {
    serveWith();
    await expect(
      configured(() => tools.call("cloudzero_budget_update", { budgetId: "b_1" })),
    ).rejects.toThrow("give at least one of name, viewId, monthlyLimits or alerts");
    expect(http?.calls).toHaveLength(0);
  });

  it("refuses an unknown budget after the read alone", async () => {
    const stub = serveWith({ status: 404, body: "{}" });
    await expect(
      configured(() => tools.call("cloudzero_budget_update", { budgetId: "b_9", name: "x" })),
    ).rejects.toThrow("no CloudZero budget b_9");
    expect(stub.calls.map((c) => c.method)).toEqual(["GET"]);
  });
});

describe("cloudzero_budget_delete", () => {
  it("reads the budget, then deletes it with no body", async () => {
    const stub = serveWith(
      JSON.stringify({ budget: BUDGET }),
      JSON.stringify({ budget: { id: "b_1" } }),
    );
    const answer = await configured(() =>
      tools.callJson("cloudzero_budget_delete", { budgetId: "b_1" }),
    );
    const del = writeOf(stub);
    expect(del?.method).toBe("DELETE");
    expect(del?.url).toBe(`${BASE}/v2/budgets/b_1`);
    expect(del?.body).toBeUndefined();
    expect(del?.headers["content-type"]).toBeUndefined();
    expect(del?.headers["cloudzero-idempotency-key"]).toMatch(UUID);
    expect(answer).toEqual({ ok: true, budgetId: "b_1" });
  });

  it("takes a reply whose budget is null as done", async () => {
    serveWith(JSON.stringify({ budget: BUDGET }), JSON.stringify({ budget: null }));
    expect(
      await configured(() => tools.callJson("cloudzero_budget_delete", { budgetId: "b_1" })),
    ).toEqual({ ok: true, budgetId: "b_1" });
  });

  it("takes a reply with no budget as done", async () => {
    serveWith(JSON.stringify({ budget: BUDGET }), "{}");
    expect(
      await configured(() => tools.callJson("cloudzero_budget_delete", { budgetId: "b_1" })),
    ).toEqual({ ok: true, budgetId: "b_1" });
  });

  it("says the change was sent when the reply names another budget", async () => {
    serveWith(JSON.stringify({ budget: BUDGET }), JSON.stringify({ budget: { id: "b_2" } }));
    await expect(
      configured(() => tools.call("cloudzero_budget_delete", { budgetId: "b_1" })),
    ).rejects.toThrow(
      "CloudZero's reply did not confirm budget b_1; the change was sent, read it back before retrying",
    );
  });

  it("refuses an unknown budget after the read alone", async () => {
    const stub = serveWith({ status: 404, body: "{}" });
    await expect(
      configured(() => tools.call("cloudzero_budget_delete", { budgetId: "b_9" })),
    ).rejects.toThrow("no CloudZero budget b_9");
    expect(stub.calls.map((c) => c.method)).toEqual(["GET"]);
  });
});

describe("standalone", () => {
  beforeEach(() => {
    resetConnectorModeForTests();
    setConnectorMode("standalone");
  });

  it("lists the writes only to a client that can be asked", () => {
    const blind = captureStandaloneTools(register, { elicitation: false }).tools;
    expect(blind.names().some((n) => WRITES.includes(n))).toBe(false);
    const asking = captureStandaloneTools(register, { elicitation: true }).tools;
    expect(WRITES.every((n) => asking.names().includes(n))).toBe(true);
  });

  it("refuses a duplicate month before asking", async () => {
    serve(JSON.stringify({ budget: BUDGET }));
    const run = await configured(() =>
      approvedStandaloneWrite(
        register,
        { NIMBUS_MCP_CLOUDZERO_WRITE_SCOPE: "view:v_1" },
        "cloudzero_budget_create",
        {
          ...CREATE,
          monthlyLimits: [
            { month: "2027-01", amount: 1 },
            { month: "2027-01", amount: 2 },
          ],
        },
      ),
    );
    expect(run.answer).toEqual({ ok: false, error: "monthlyLimits names 2027-01 twice" });
    expect(http?.calls).toHaveLength(0);
  });

  it("creates under its view's scope, and refuses another view", async () => {
    const stub = serve(JSON.stringify({ budget: BUDGET }));
    const scope = { NIMBUS_MCP_CLOUDZERO_WRITE_SCOPE: "view:v_1" };
    const run = await configured(() =>
      approvedStandaloneWrite(register, scope, "cloudzero_budget_create", CREATE),
    );
    expect(run.answer).toMatchObject({ ok: true, budget: { id: "b_1" } });
    const out = await configured(() =>
      approvedStandaloneWrite(register, scope, "cloudzero_budget_create", {
        ...CREATE,
        viewId: "v_2",
      }),
    );
    expect(out.answer).toEqual({
      ok: false,
      error: "out of scope: view:v_2 is not in NIMBUS_MCP_CLOUDZERO_WRITE_SCOPE",
    });
    expect(stub.calls.map((c) => c.method)).toEqual(["POST"]);
  });

  it("refuses moving an in-scope budget to a view out of scope", async () => {
    const stub = serveWith();
    const out = await configured(() =>
      approvedStandaloneWrite(
        register,
        { NIMBUS_MCP_CLOUDZERO_WRITE_SCOPE: "budget:b_1" },
        "cloudzero_budget_update",
        { budgetId: "b_1", viewId: "v_2" },
      ),
    );
    expect(out.answer).toEqual({
      ok: false,
      error: "out of scope: view:v_2 is not in NIMBUS_MCP_CLOUDZERO_WRITE_SCOPE",
    });
    expect(stub.calls).toHaveLength(0);
  });

  it("records the budget as CloudZero wrote it before an update", async () => {
    serveWith();
    const run = await configured(() =>
      approvedStandaloneWrite(
        register,
        { NIMBUS_MCP_CLOUDZERO_WRITE_SCOPE: "budget:b_1" },
        "cloudzero_budget_update",
        { budgetId: "b_1", name: "Renamed" },
      ),
    );
    expect(run.answer).toMatchObject({ ok: true });
    const executed = run.audit.find((e) => e.outcome === "executed");
    expect(executed?.detail["preState"]).toMatchObject({
      id: "b_1",
      name: "Prod monthly",
      planned_limits: BUDGET.planned_limits,
    });
    expect(executed?.detail["preState"]).not.toHaveProperty("current");
  });

  it("refuses deleting a budget out of scope", async () => {
    serveWith();
    const out = await configured(() =>
      approvedStandaloneWrite(
        register,
        { NIMBUS_MCP_CLOUDZERO_WRITE_SCOPE: "budget:b_1" },
        "cloudzero_budget_delete",
        { budgetId: "b_2" },
      ),
    );
    expect(out.answer).toEqual({
      ok: false,
      error: "out of scope: budget:b_2 is not in NIMBUS_MCP_CLOUDZERO_WRITE_SCOPE",
    });
  });
});
