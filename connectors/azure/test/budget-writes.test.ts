import { describe, expect, it } from "bun:test";
import { approvedStandaloneWrite, withEnv } from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { registerAzureTools } from "../src/tools.ts";
import { DOC_BUDGET } from "./azure-fixtures.ts";
import { ARM, armCalls, azure, SCOPE, SP, SUB, text, useAzureTools } from "./azure-harness.ts";

const t = useAzureTools(() => setConnectorMode("gateway"));
const BUDGET_URL = `${ARM}${SCOPE}/providers/Microsoft.Consumption/budgets/team?api-version=2026-06-01`;
const AG = `/subscriptions/${SUB}/resourceGroups/rg/providers/microsoft.insights/actionGroups/ops`;
const ALERT = { threshold: 80, contactEmails: ["fin@example.com"] };
const CREATE = {
  scope: SCOPE,
  name: "team",
  amount: 500,
  startDate: "2026-12-01",
  alerts: [ALERT],
};

const call = (tool: string, args: Record<string, unknown>) =>
  text(() => t.tools().call(tool, args));

describe("azure_budget_create", () => {
  it("PUTs a Cost budget whose alerts are a map keyed by type, operator and threshold", async () => {
    const stub = azure((req) =>
      req.method === "GET"
        ? { status: 404, body: "{}" }
        : { status: 201, body: JSON.stringify(DOC_BUDGET) },
    );
    const out = JSON.parse(
      await call("azure_budget_create", {
        ...CREATE,
        timeGrain: "Quarterly",
        endDate: "2027-11-30",
        alerts: [ALERT, { threshold: 100, thresholdType: "Forecasted", contactGroups: [AG] }],
      }),
    );
    expect(out).toEqual({ ok: true, scope: SCOPE, name: "team" });
    const [get, put] = armCalls(stub);
    expect(get?.method).toBe("GET");
    expect(put?.method).toBe("PUT");
    expect(put?.url).toBe(BUDGET_URL);
    expect(JSON.parse(put?.body ?? "{}")).toEqual({
      properties: {
        category: "Cost",
        amount: 500,
        timeGrain: "Quarterly",
        timePeriod: { startDate: "2026-12-01T00:00:00Z", endDate: "2027-11-30T00:00:00Z" },
        notifications: {
          Actual_GreaterThan_80: {
            enabled: true,
            operator: "GreaterThan",
            threshold: 80,
            thresholdType: "Actual",
            contactEmails: ["fin@example.com"],
            contactGroups: [],
          },
          Forecasted_GreaterThan_100: {
            enabled: true,
            operator: "GreaterThan",
            threshold: 100,
            thresholdType: "Forecasted",
            contactEmails: [],
            contactGroups: [AG],
          },
        },
      },
    });
  });

  it("the handler itself refuses every cross-field rule (gateway mode never runs refuseBefore)", async () => {
    const stub = azure(() => "{}");
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ startDate: "2017-05-01" }, "2017-06-01"],
      [{ endDate: "2026-11-30" }, "after the start"],
      [{ alerts: [ALERT, { ...ALERT }] }, "same"],
      [{ alerts: [{ threshold: 50 }] }, "an email or an action group"],
      [
        {
          scope: "/providers/Microsoft.Billing/billingAccounts/1",
          alerts: [{ threshold: 50, contactGroups: [AG] }],
        },
        "subscription or resource group",
      ],
      [{ startDate: "2026-12-02" }, "first of a month"],
    ];
    for (const [change, says] of cases) {
      expect(await call("azure_budget_create", { ...CREATE, ...change })).toContain(says);
    }
    expect(armCalls(stub)).toHaveLength(0);
  });
});

describe("azure_budget_create on a taken name", () => {
  it("refuses rather than replacing a budget that already exists", async () => {
    const stub = azure(() => JSON.stringify(DOC_BUDGET));
    expect(await call("azure_budget_create", CREATE)).toContain("already exists");
    expect(armCalls(stub).map((c) => c.method)).toEqual(["GET"]);
  });
});

describe("azure_budget_update", () => {
  it("reads, keeps only the writable properties, merges the change and PUTs with the read eTag", async () => {
    const stub = azure((req) =>
      req.method === "GET" ? JSON.stringify(DOC_BUDGET) : JSON.stringify(DOC_BUDGET),
    );
    expect(
      JSON.parse(await call("azure_budget_update", { scope: SCOPE, name: "team", amount: 900 })),
    ).toEqual({
      ok: true,
      scope: SCOPE,
      name: "team",
    });
    const [get, put] = armCalls(stub);
    expect(get?.method).toBe("GET");
    const sent = JSON.parse(put?.body ?? "{}");
    expect(sent.eTag).toBe(DOC_BUDGET.eTag);
    expect(sent.properties.amount).toBe(900);
    expect(sent.properties.timeGrain).toBe("Monthly");
    expect(sent.properties.notifications).toEqual(DOC_BUDGET.properties.notifications);
    expect(sent.properties.currentSpend).toBeUndefined();
  });

  it("an end date and alerts replace the old ones; a budget with no eTag is PUT without one", async () => {
    const { eTag: _drop, ...noTag } = DOC_BUDGET;
    const stub = azure(() => JSON.stringify(noTag));
    await call("azure_budget_update", {
      scope: SCOPE,
      name: "team",
      endDate: "2027-12-31",
      alerts: [ALERT],
    });
    const sent = JSON.parse(armCalls(stub)[1]?.body ?? "{}");
    expect(sent.eTag).toBeUndefined();
    expect(sent.properties.timePeriod).toEqual({
      startDate: "2017-10-01T00:00:00Z",
      endDate: "2027-12-31T00:00:00Z",
    });
    expect(Object.keys(sent.properties.notifications)).toEqual(["Actual_GreaterThan_80"]);
  });

  it("a 412 says the budget changed since it was read; a 404 says not found; nothing to change is refused", async () => {
    azure((req) =>
      req.method === "GET" ? JSON.stringify(DOC_BUDGET) : { status: 412, body: "{}" },
    );
    expect(await call("azure_budget_update", { scope: SCOPE, name: "team", amount: 1 })).toContain(
      "changed since it was read",
    );
    azure(() => ({ status: 404, body: "{}" }));
    expect(await call("azure_budget_update", { scope: SCOPE, name: "team", amount: 1 })).toContain(
      "no budget team",
    );
    const stub = azure(() => "{}");
    expect(await call("azure_budget_update", { scope: SCOPE, name: "team" })).toContain(
      "nothing to change",
    );
    expect(
      await call("azure_budget_update", { scope: SCOPE, name: "team", alerts: [{ threshold: 5 }] }),
    ).toContain("an email or an action group");
    expect(armCalls(stub)).toHaveLength(0);
  });
});

describe("azure_budget_delete", () => {
  it("sends DELETE and accepts an empty 200", async () => {
    const stub = azure(() => ({ status: 200, body: "" }));
    expect(JSON.parse(await call("azure_budget_delete", { scope: SCOPE, name: "team" }))).toEqual({
      ok: true,
      scope: SCOPE,
      name: "team",
    });
    expect(armCalls(stub)[0]?.method).toBe("DELETE");
    expect(armCalls(stub)[0]?.url).toBe(BUDGET_URL);
  });
});

describe("the budget writes standalone", () => {
  const standalone = (scope: string, tool: string, args: Record<string, unknown>) => {
    resetConnectorModeForTests();
    setConnectorMode("standalone");
    return withEnv(SP, () =>
      approvedStandaloneWrite(
        registerAzureTools,
        { NIMBUS_MCP_AZURE_WRITE_SCOPE: scope },
        tool,
        args,
      ),
    );
  };

  it("a budget of the same name at another scope is out of scope, and nothing is sent", async () => {
    const stub = azure(() => JSON.stringify(DOC_BUDGET));
    const run = await standalone(
      `budget:/subscriptions/11111111-2222-3333-4444-555555555555/team`,
      "azure_budget_delete",
      { scope: SCOPE, name: "team" },
    );
    expect(run.answer).toMatchObject({ ok: false, error: expect.stringContaining("out of scope") });
    expect(armCalls(stub)).toHaveLength(0);
  });

  it("an in-scope delete runs once approved and records the budget it deleted", async () => {
    azure((req) => (req.method === "GET" ? JSON.stringify(DOC_BUDGET) : { status: 200, body: "" }));
    const run = await standalone(`budget:${SCOPE}/team`, "azure_budget_delete", {
      scope: SCOPE,
      name: "team",
    });
    expect(run.answer).toEqual({ ok: true, scope: SCOPE, name: "team" });
    expect(run.audit.find((e) => e.outcome === "executed")?.detail["preState"]).toEqual(DOC_BUDGET);
  });
});
