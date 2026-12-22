import { describe, expect, it } from "bun:test";
import { budgetPreState, cloudzeroBudget } from "../src/budget.ts";
import { BUDGET } from "./fixtures.ts";

/** 2026-12-22T10:00:00Z */
const NOW = Date.UTC(2026, 11, 22, 10);

describe("cloudzeroBudget", () => {
  it("maps a budget to the cost kit's shape, months and alerts sorted", () => {
    expect(cloudzeroBudget(BUDGET, NOW)).toEqual({
      id: "b_1",
      name: "Prod monthly",
      type: "real_cost",
      period: "monthly",
      limit: 1000,
      unit: null,
      currency: null,
      actualSpend: 412.25,
      forecastedSpend: null,
      startDate: "2026-12-01",
      endDate: "2026-12-31",
      viewId: "v_1",
      monthlyLimits: [
        { month: "2026-11", amount: 900 },
        { month: "2026-12", amount: 1000 },
        { month: "2027-01", amount: 1100.5 },
      ],
      skippedMonths: 0,
      alerts: [
        { percent: 80, enabled: false },
        { percent: 100, enabled: true },
      ],
      created: "1764547200",
      lastUpdated: "1766400000",
    });
  });

  it("takes this month's planned amount when current is not expanded, with no window", () => {
    const { current: _c, ...bare } = BUDGET;
    expect(cloudzeroBudget(bare, NOW)).toMatchObject({
      limit: 1000,
      actualSpend: null,
      startDate: null,
      endDate: null,
    });
  });

  it("reads an unreadable amount as null, and drops and counts a key that is not a month", () => {
    const budget = cloudzeroBudget(
      {
        ...BUDGET,
        planned_limits: {
          monthly: {
            "2026-12-01T00:00:00Z": { amount: "lots" },
            "not-a-date": { amount: "1" },
            "2026-13-01T00:00:00Z": { amount: "1" },
          },
        },
        current: { actual: "x", planned: "y" },
      },
      NOW,
    );
    expect(budget?.monthlyLimits).toEqual([{ month: "2026-12", amount: null }]);
    expect(budget?.skippedMonths).toBe(2);
    expect(budget?.limit).toBeNull();
    expect(budget?.actualSpend).toBeNull();
  });

  it("drops an alert whose key is not a percent from 1 to 100", () => {
    expect(
      cloudzeroBudget({ ...BUDGET, alerts: { "0": "Y", "101": "Y", x: "Y", "50": "Y" } }, NOW)
        ?.alerts,
    ).toEqual([{ percent: 50, enabled: true }]);
  });

  it("is null without an id or a name", () => {
    expect(cloudzeroBudget({ ...BUDGET, id: "" }, NOW)).toBeNull();
    expect(cloudzeroBudget({ ...BUDGET, name: undefined }, NOW)).toBeNull();
    expect(cloudzeroBudget(null, NOW)).toBeNull();
  });
});

describe("budgetPreState", () => {
  it("records the view by its id alone, whatever else CloudZero puts beside it", () => {
    const raw = {
      ...BUDGET,
      view: { id: "v_1", connections: { email: { addresses: ["a@b.example"] } } },
    };
    expect(budgetPreState(raw)["view"]).toEqual({ id: "v_1" });
  });

  it("keeps the allow-listed fields as CloudZero wrote them, and nothing else", () => {
    expect(budgetPreState({ ...BUDGET, extra: "dropped" })).toEqual({
      id: "b_1",
      name: "Prod monthly",
      view: { id: "v_1" },
      planned_limits: BUDGET.planned_limits,
      alerts: BUDGET.alerts,
      cost_type: "real_cost",
      granularity: "monthly",
      created: "1764547200",
      last_updated: "1766400000",
    });
  });
});
