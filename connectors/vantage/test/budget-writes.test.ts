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
import { registerVantageToolsWith, VANTAGE_TOOL_NAMES } from "../src/tools.ts";
import { BUDGET, configured, TEST_TOKEN } from "./fixtures.ts";

const BUDGETS = "https://api.vantage.sh/v2/budgets";
const DEPS = { now: () => Date.UTC(2026, 11, 15), sleep: async () => undefined };
const WRITES = ["vantage_budget_create", "vantage_budget_update", "vantage_budget_delete"];

const register = (server: never) => registerVantageToolsWith(server, DEPS);

let tools: CapturedTools;
let http: FetchStub | undefined;

function serve(reply: StubReply | ((req: RecordedRequest) => StubReply | undefined)): FetchStub {
  http?.restore();
  http = stubFetch(reply);
  return http;
}

/** The JSON body a request carried. */
function bodyOf(req: RecordedRequest): unknown {
  return JSON.parse(req.body ?? "null");
}

const PERIOD = { startDate: "2027-01-01", endDate: "2027-01-31", amount: 100 };
const CREATE = { name: "Prod", workspaceToken: "wrkspc_a", periods: [PERIOD] };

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

describe("the budget writes (gateway mode)", () => {
  it("are registered after the reads", () => {
    expect(VANTAGE_TOOL_NAMES.slice(-3)).toEqual(WRITES);
    expect(tools.registrationOrder()).toEqual([...VANTAGE_TOOL_NAMES]);
  });

  it("create POSTs every field in Vantage's names and returns the created budget", async () => {
    const stub = serve({ status: 201, body: JSON.stringify(BUDGET) });
    const answer = await configured(() =>
      tools.callJson("vantage_budget_create", {
        name: "Prod",
        workspaceToken: "wrkspc_a",
        costReportToken: "rprt_b",
        type: "usage",
        unit: "hours",
        periods: [PERIOD, { startDate: "2027-02-01", amount: 50.5 }],
        cadence: { startsAt: "2027-01-01", intervalCount: 1, intervalUnit: "month" },
      }),
    );
    expect(`${stub.only.method} ${stub.only.url}`).toBe(`POST ${BUDGETS}`);
    expect(stub.only.headers["authorization"]).toBe(`Bearer ${TEST_TOKEN}`);
    expect(bodyOf(stub.only)).toEqual({
      name: "Prod",
      workspace_token: "wrkspc_a",
      cost_report_token: "rprt_b",
      type: "usage",
      unit: "hours",
      periods: [
        { start_at: "2027-01-01", end_at: "2027-01-31", amount: 100 },
        { start_at: "2027-02-01", amount: 50.5 },
      ],
      period_cadence: { starts_at: "2027-01-01", interval_count: 1, interval_unit: "month" },
    });
    expect(answer).toMatchObject({ ok: true, budget: { token: "bdgt_example", limit: 1234.5 } });
  });

  it("create sends VANTAGE_WORKSPACE_TOKEN as the workspace when no workspaceToken is given", async () => {
    const stub = serve({ status: 201, body: JSON.stringify(BUDGET) });
    await configured(
      () => tools.call("vantage_budget_create", { name: "Prod", periods: [PERIOD] }),
      { VANTAGE_WORKSPACE_TOKEN: "wrkspc_env" },
    );
    expect(bodyOf(stub.only)).toEqual({
      name: "Prod",
      workspace_token: "wrkspc_env",
      periods: [{ start_at: "2027-01-01", end_at: "2027-01-31", amount: 100 }],
    });
  });

  it("update PUTs only the fields given, to the encoded token", async () => {
    const stub = serve(JSON.stringify(BUDGET));
    const answer = await configured(() =>
      tools.callJson("vantage_budget_update", {
        budgetToken: "bdgt_example",
        name: "Renamed",
        costReportToken: "rprt_c",
        periods: [PERIOD],
      }),
    );
    expect(`${stub.only.method} ${stub.only.url}`).toBe(`PUT ${BUDGETS}/bdgt_example`);
    expect(bodyOf(stub.only)).toEqual({
      name: "Renamed",
      cost_report_token: "rprt_c",
      periods: [{ start_at: "2027-01-01", end_at: "2027-01-31", amount: 100 }],
    });
    expect(answer).toMatchObject({ ok: true, budget: { token: "bdgt_example" } });
  });

  it("update takes back the periods a read returned, an open end read as null included", async () => {
    const stub = serve(JSON.stringify(BUDGET));
    await configured(() =>
      tools.callJson("vantage_budget_update", {
        budgetToken: "bdgt_example",
        periods: [
          { startDate: "2027-01-01", endDate: "2027-01-31", amount: 100 },
          { startDate: "2027-02-01", endDate: null, amount: 120 },
        ],
      }),
    );
    expect(bodyOf(stub.only)).toEqual({
      periods: [
        { start_at: "2027-01-01", end_at: "2027-01-31", amount: 100 },
        { start_at: "2027-02-01", amount: 120 },
      ],
    });
  });

  it("delete sends DELETE and answers a 204 with no body", async () => {
    const stub = serve({ status: 204, body: "" });
    const answer = await configured(() =>
      tools.callJson("vantage_budget_delete", { budgetToken: "bdgt_example" }),
    );
    expect(`${stub.only.method} ${stub.only.url}`).toBe(`DELETE ${BUDGETS}/bdgt_example`);
    expect(stub.only.body).toBeUndefined();
    expect(answer).toEqual({ ok: true, budgetToken: "bdgt_example" });
  });

  it("does not throw after a 2xx whose body is not a budget: the write was applied", async () => {
    serve({ status: 201, body: "{}" });
    expect(await configured(() => tools.callJson("vantage_budget_create", CREATE))).toEqual({
      ok: true,
      budget: null,
    });
    serve({ status: 200, body: "" });
    expect(
      await configured(() =>
        tools.callJson("vantage_budget_update", { budgetToken: "bdgt_example", name: "X" }),
      ),
    ).toEqual({ ok: true, budget: null });
  });

  it("names the Write scope on a 403, and does not read a 500 that quotes 403 as one", async () => {
    serve({ status: 403, body: '{"errors":["Forbidden"]}' });
    await configured(async () => {
      await expect(tools.call("vantage_budget_create", CREATE)).rejects.toThrow(
        /^Vantage refused the write \(403\): the API token needs the Write scope, or access to this workspace\. .*Forbidden/,
      );
    });
    serve({ status: 500, body: "proxy said 403: nope" });
    await configured(async () => {
      const err = await tools.call("vantage_budget_create", CREATE).then(
        () => undefined,
        (e: unknown) => e as Error,
      );
      expect(err?.message).toStartWith("Vantage POST /budgets 500:");
      expect(err?.message).not.toContain("Write scope");
    });
  });

  it("stops at a 429 with the rate-limit error and sends no second request", async () => {
    const stub = serve({ status: 429, body: "", headers: { "x-rate-limit-reset": "1798000000" } });
    await configured(async () => {
      await expect(tools.call("vantage_budget_create", CREATE)).rejects.toThrow(
        "Vantage 429: rate limited",
      );
    });
    expect(stub.calls).toHaveLength(1);
  });

  it("names the missing budget on a 404 for update and delete", async () => {
    serve({ status: 404, body: '{"errors":["Not Found"]}' });
    await configured(async () => {
      await expect(
        tools.call("vantage_budget_update", { budgetToken: "bdgt_gone", name: "X" }),
      ).rejects.toThrow("no Vantage budget bdgt_gone");
      await expect(
        tools.call("vantage_budget_delete", { budgetToken: "bdgt_gone" }),
      ).rejects.toThrow("no Vantage budget bdgt_gone");
    });
  });

  it("refuses a budget token outside the token alphabet at the schema, before any request", async () => {
    const stub = serve({ status: 204, body: "" });
    await configured(async () => {
      for (const bad of ["a/b", "..", "a?b", "a%2Fb", "a b", ""]) {
        for (const tool of ["vantage_budget_update", "vantage_budget_delete"]) {
          await expect(tools.call(tool, { budgetToken: bad, name: "X" })).rejects.toThrow(
            "a Vantage token",
          );
        }
      }
    });
    expect(stub.calls).toHaveLength(0);
  });

  describe("refuses before any request", () => {
    const refusals: [string, string, Record<string, unknown>, Record<string, string>?][] = [
      [
        "an update with nothing to change",
        "give at least one of name, costReportToken or periods",
        { budgetToken: "bdgt_example" },
      ],
      [
        "a period that ends before it starts",
        "ends (2027-01-01) before it starts (2027-01-31)",
        { ...CREATE, periods: [{ startDate: "2027-01-31", endDate: "2027-01-01", amount: 1 }] },
      ],
      [
        "two periods that overlap by more than a boundary day, given unsorted",
        "periods starting 2027-01-01 and 2027-01-15 overlap",
        {
          ...CREATE,
          periods: [
            { startDate: "2027-01-15", endDate: "2027-02-27", amount: 1 },
            { startDate: "2027-01-01", endDate: "2027-01-31", amount: 1 },
          ],
        },
      ],
      [
        "a period after an open-ended one",
        "periods starting 2027-01-01 and 2027-06-01 overlap",
        {
          ...CREATE,
          periods: [
            { startDate: "2027-01-01", amount: 1 },
            { startDate: "2027-06-01", endDate: "2027-06-30", amount: 1 },
          ],
        },
      ],
      [
        "a unit on a cost budget",
        'unit is only for a usage budget (type: "usage")',
        { ...CREATE, unit: "hours" },
      ],
      [
        "a create with no workspace",
        "workspaceToken or VANTAGE_WORKSPACE_TOKEN must be set",
        {
          name: "Prod",
          periods: [PERIOD],
        },
      ],
    ];
    for (const [what, message, args] of refusals) {
      it(what, async () => {
        const stub = serve({ status: 201, body: JSON.stringify(BUDGET) });
        const tool = "budgetToken" in args ? "vantage_budget_update" : "vantage_budget_create";
        await configured(async () => {
          await expect(tools.call(tool, args)).rejects.toThrow(message);
        });
        expect(stub.calls).toHaveLength(0);
      });
    }

    it("accepts two periods that share only a boundary day (Vantage's end convention is unverified)", async () => {
      const stub = serve({ status: 201, body: JSON.stringify(BUDGET) });
      await configured(async () => {
        await tools.call("vantage_budget_create", {
          ...CREATE,
          periods: [
            { startDate: "2027-02-01", endDate: "2027-03-01", amount: 1 },
            { startDate: "2027-01-01", endDate: "2027-02-01", amount: 1 },
          ],
        });
      });
      expect(stub.only.method).toBe("POST");
    });

    it("a calendar day that does not exist, and an empty period list, at the schema", async () => {
      const stub = serve({ status: 201, body: JSON.stringify(BUDGET) });
      await configured(async () => {
        for (const day of ["2026-02-30", "2027-02-29"]) {
          await expect(
            tools.call("vantage_budget_create", {
              ...CREATE,
              periods: [{ startDate: day, amount: 1 }],
            }),
          ).rejects.toThrow("a calendar day that exists");
        }
        for (const day of ["2027-1-01", "2027-01-01T00:00:00Z"]) {
          await expect(
            tools.call("vantage_budget_create", {
              ...CREATE,
              periods: [{ startDate: day, amount: 1 }],
            }),
          ).rejects.toThrow("a YYYY-MM-DD day");
        }
        await expect(
          tools.call("vantage_budget_create", { ...CREATE, periods: [] }),
        ).rejects.toThrow("expected array to have >=1 items");
        await expect(
          tools.call("vantage_budget_update", { budgetToken: "bdgt_example", periods: [] }),
        ).rejects.toThrow("expected array to have >=1 items");
      });
      expect(stub.calls).toHaveLength(0);
    });
  });
});

describe("the budget writes (standalone mode)", () => {
  beforeEach(() => {
    resetConnectorModeForTests();
    setConnectorMode("standalone");
  });

  it("are listed only to a client that can ask a human", async () => {
    await withEnv({ NIMBUS_MCP_VANTAGE_WRITE_SCOPE: "workspace:wrkspc_a" }, () => {
      const blind = captureStandaloneTools(register, { elicitation: false }).tools;
      expect(blind.names().some((n) => WRITES.includes(n))).toBe(false);
      const asking = captureStandaloneTools(register, { elicitation: true }).tools;
      expect(WRITES.every((n) => asking.names().includes(n))).toBe(true);
    });
  });

  it("creates under a workspace: scope, and refuses another workspace without a request", async () => {
    const stub = serve({ status: 201, body: JSON.stringify(BUDGET) });
    const scope = { NIMBUS_MCP_VANTAGE_WRITE_SCOPE: "workspace:wrkspc_a" };
    const run = await configured(() =>
      approvedStandaloneWrite(register, scope, "vantage_budget_create", CREATE),
    );
    expect(run.answer).toMatchObject({ ok: true, budget: { token: "bdgt_example" } });
    expect(run.chain.ok).toBe(true);
    const out = await configured(() =>
      approvedStandaloneWrite(register, scope, "vantage_budget_create", {
        ...CREATE,
        workspaceToken: "wrkspc_other",
      }),
    );
    expect(JSON.stringify(out.answer)).toContain("wrkspc_other");
    expect((out.answer as { ok: boolean }).ok).toBe(false);
    expect(stub.calls.map((c) => c.method)).toEqual(["POST"]);
  });

  it("updates and deletes under a budget: scope, recording the budget first, without its series", async () => {
    const stub = serve((req) =>
      req.method === "GET"
        ? JSON.stringify(BUDGET)
        : { status: req.method === "DELETE" ? 204 : 200, body: "" },
    );
    const scope = { NIMBUS_MCP_VANTAGE_WRITE_SCOPE: "budget:bdgt_example" };
    for (const [tool, args] of [
      ["vantage_budget_update", { budgetToken: "bdgt_example", name: "Renamed" }],
      ["vantage_budget_delete", { budgetToken: "bdgt_example" }],
    ] as const) {
      const run = await configured(() => approvedStandaloneWrite(register, scope, tool, args));
      expect((run.answer as { ok: boolean }).ok).toBe(true);
      const executed = run.audit.find((e) => e.outcome === "executed");
      expect(executed?.detail["preState"]).toMatchObject({
        token: "bdgt_example",
        name: "Production",
      });
    }
    expect(stub.calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      `GET ${BUDGETS}/bdgt_example`,
      `PUT ${BUDGETS}/bdgt_example`,
      `GET ${BUDGETS}/bdgt_example`,
      `DELETE ${BUDGETS}/bdgt_example`,
    ]);
    const other = await configured(() =>
      approvedStandaloneWrite(register, scope, "vantage_budget_delete", {
        budgetToken: "bdgt_other",
      }),
    );
    expect(other.answer).toEqual({
      ok: false,
      error: "out of scope: budget:bdgt_other is not in NIMBUS_MCP_VANTAGE_WRITE_SCOPE",
    });
    expect(stub.calls).toHaveLength(4);
  });

  it("refuses a budget token outside the token alphabet at the schema, before any request", async () => {
    const stub = serve({ status: 204, body: "" });
    for (const bad of ["a/b", "..", "a?b", "a%2Fb", "a b"]) {
      for (const tool of ["vantage_budget_update", "vantage_budget_delete"]) {
        const err = await configured(() =>
          approvedStandaloneWrite(
            register,
            { NIMBUS_MCP_VANTAGE_WRITE_SCOPE: `budget:${bad}` },
            tool,
            { budgetToken: bad, name: "X" },
          ),
        ).then(
          (run) => JSON.stringify(run.answer),
          (e: unknown) => (e instanceof Error ? e.message : String(e)),
        );
        expect(err).toContain("a Vantage token");
      }
    }
    expect(stub.calls).toHaveLength(0);
  });

  it("refuses a create with no workspace before asking, as a recorded refusal", async () => {
    const stub = serve({ status: 201, body: JSON.stringify(BUDGET) });
    const run = await configured(() =>
      approvedStandaloneWrite(
        register,
        { NIMBUS_MCP_VANTAGE_WRITE_SCOPE: "workspace:wrkspc_a" },
        "vantage_budget_create",
        { name: "Prod", periods: [PERIOD] },
      ),
    );
    expect(run.answer).toEqual({
      ok: false,
      error: "workspaceToken or VANTAGE_WORKSPACE_TOKEN must be set",
    });
    expect(stub.calls).toHaveLength(0);
  });
});

describe("a budget write that times out", () => {
  const SENTENCE =
    "no answer in time; the change may have been applied, read it back before retrying";
  const timedOut = (req: RecordedRequest): StubReply => {
    throw new DOMException(`The operation was aborted: ${req.method}`, "AbortError");
  };

  it.each([
    ["vantage_budget_create", CREATE, "POST /budgets"],
    ["vantage_budget_update", { budgetToken: "bdgt_a", name: "x" }, "PUT /budgets/bdgt_a"],
    ["vantage_budget_delete", { budgetToken: "bdgt_a" }, "DELETE /budgets/bdgt_a"],
  ])("%s says the change may have been applied", async (tool, args, request) => {
    serve(timedOut);
    await expect(configured(() => tools.call(tool, args))).rejects.toThrow(
      `Vantage ${request}: ${SENTENCE}`,
    );
  });

  it("a read does not", async () => {
    serve(timedOut);
    await expect(
      configured(() => tools.call("vantage_budget_get", { budgetToken: "bdgt_a" })),
    ).rejects.toThrow(/^The operation was aborted: GET$/);
  });
});
