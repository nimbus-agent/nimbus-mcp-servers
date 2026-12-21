import { describe, expect, it, test } from "bun:test";
import { budgetPage, etagOf, toBudget, writableProperties } from "../src/budgets.ts";
import { ARM, armCalls, azure, SCOPE, text, useAzureTools } from "./azure-harness.ts";

/** The documentation's sample budget (Budgets - Create Or Update, 2026-06-01). */
export const DOC_BUDGET = {
  name: "TestBudget",
  type: "Microsoft.Consumption/budgets",
  eTag: '"1d34d012214157f"',
  id: "subscriptions/00000000-0000-0000-0000-000000000000/providers/Microsoft.Consumption/budgets/TestBudget",
  properties: {
    amount: 100.65,
    category: "Cost",
    currentSpend: { amount: 80.89, unit: "USD" },
    filter: { and: [] },
    notifications: {
      Actual_GreaterThan_80_Percent: {
        contactEmails: ["a@example.com"],
        enabled: true,
        operator: "GreaterThan",
        threshold: 80,
        thresholdType: "Actual",
      },
    },
    timeGrain: "Monthly",
    timePeriod: { endDate: "2018-10-31T00:00:00Z", startDate: "2017-10-01T00:00:00Z" },
  },
};

describe("toBudget", () => {
  test("reads the documentation's sample into the cost kit's shape", () => {
    expect(toBudget(DOC_BUDGET)).toEqual({
      name: "TestBudget",
      type: "Cost",
      period: "Monthly",
      limit: 100.65,
      unit: "USD",
      currency: "USD",
      actualSpend: 80.89,
      forecastedSpend: null,
      startDate: "2017-10-01",
      endDate: "2018-10-31",
    });
  });

  test("guesses nothing: a bad amount is null, the unit falls back to the forecast's, a usage budget has no currency", () => {
    const b = toBudget({
      name: "x",
      properties: { amount: "lots", category: "Usage", forecastSpend: { amount: 3, unit: "GB" } },
    });
    expect(b).toMatchObject({
      limit: null,
      unit: "GB",
      currency: null,
      forecastedSpend: 3,
      actualSpend: null,
    });
    expect(toBudget({ properties: {} })).toBeNull();
  });

  test("a list page skips an item with no name and counts it", () => {
    expect(
      budgetPage({ value: [DOC_BUDGET, { properties: {} }], nextLink: `${ARM}/x?$skiptoken=n2` }),
    ).toMatchObject({ items: [{ name: "TestBudget" }], nextCursor: "n2", skipped: 1 });
    expect(budgetPage(null)).toEqual({ items: [], nextCursor: null, skipped: 0 });
  });

  test("etagOf and writableProperties keep only what a PUT may send back", () => {
    expect(etagOf(DOC_BUDGET)).toBe('"1d34d012214157f"');
    expect(etagOf({})).toBeNull();
    const w = writableProperties(DOC_BUDGET);
    expect(Object.keys(w).sort()).toEqual([
      "amount",
      "category",
      "filter",
      "notifications",
      "timeGrain",
      "timePeriod",
    ]);
  });
});

describe("the budget read tools", () => {
  const t = useAzureTools();

  it("azure_budget_list reads a scope's budgets, with the cursor as $skiptoken", async () => {
    const stub = azure(() => JSON.stringify({ value: [DOC_BUDGET] }));
    const out = JSON.parse(
      await text(() => t.tools().call("azure_budget_list", { scope: SCOPE, cursor: "c&x=1" })),
    );
    expect(out.items[0].name).toBe("TestBudget");
    const call = armCalls(stub)[0];
    expect(call?.method).toBe("GET");
    expect(call?.url).toBe(
      `${ARM}${SCOPE}/providers/Microsoft.Consumption/budgets?api-version=2026-06-01&$skiptoken=c%26x%3D1`,
    );
  });

  it("azure_budget_get reads one budget; a 404 says it is not in that scope", async () => {
    const stub = azure(() => JSON.stringify(DOC_BUDGET));
    const out = JSON.parse(
      await text(() => t.tools().call("azure_budget_get", { scope: SCOPE, name: "TestBudget" })),
    );
    expect(out.limit).toBe(100.65);
    expect(armCalls(stub)[0]?.url).toBe(
      `${ARM}${SCOPE}/providers/Microsoft.Consumption/budgets/TestBudget?api-version=2026-06-01`,
    );
    azure(() => ({ status: 404, body: '{"error":{"code":"NotFound"}}' }));
    expect(
      await text(() => t.tools().call("azure_budget_get", { scope: SCOPE, name: "gone" })),
    ).toContain(`no budget gone in ${SCOPE}`);
  });

  it("refuses a budget name that could leave its segment, before any request", async () => {
    const stub = azure(() => "{}");
    expect(
      await text(() => t.tools().call("azure_budget_get", { scope: SCOPE, name: "../x" })),
    ).toContain("budget name");
    expect(armCalls(stub)).toHaveLength(0);
  });
});
