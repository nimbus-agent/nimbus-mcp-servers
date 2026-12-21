// Documentation-shaped Budgets objects (API_budgets_Budget.html), never a live recording.
import { describe, expect, it } from "bun:test";
import { awsBudget, budgetName, createAccountId } from "../src/budgets.ts";

const COST_BUDGET = {
  BudgetName: "monthly-total",
  BudgetType: "COST",
  TimeUnit: "MONTHLY",
  BudgetLimit: { Amount: "1000.0", Unit: "USD" },
  CalculatedSpend: {
    ActualSpend: { Amount: "412.5", Unit: "USD" },
    ForecastedSpend: { Amount: "980", Unit: "USD" },
  },
  TimePeriod: { Start: "2026-01-01T00:00:00+00:00", End: 3_706_473_600 },
};

describe("awsBudget", () => {
  it("reads a cost budget", () => {
    expect(awsBudget(COST_BUDGET)).toEqual({
      name: "monthly-total",
      type: "COST",
      period: "MONTHLY",
      limit: 1000,
      unit: "USD",
      currency: "USD",
      actualSpend: 412.5,
      forecastedSpend: 980,
      startDate: "2026-01-01",
      endDate: "2087-06-15",
    });
  });

  it("a usage budget's unit is not a currency", () => {
    const b = awsBudget({
      ...COST_BUDGET,
      BudgetType: "USAGE",
      BudgetLimit: { Amount: "500", Unit: "GB" },
      CalculatedSpend: undefined,
    });
    expect([b?.unit, b?.currency, b?.actualSpend]).toEqual(["GB", null, null]);
  });

  it("a limit that is not a number is null, never 0, and the budget is still read", () => {
    expect(awsBudget({ ...COST_BUDGET, BudgetLimit: { Amount: "lots", Unit: "USD" } })?.limit).toBe(
      null,
    );
  });

  it("a budget without a name is not read", () => {
    expect(awsBudget({ ...COST_BUDGET, BudgetName: "" })).toBeNull();
    expect(awsBudget("x")).toBeNull();
  });
});

describe("budgetName", () => {
  it.each([["a:b"], ["a\\b"], ["x/action/y"], ["-flag"], ["file://x"], [""], ["n".repeat(101)]])(
    "refuses %s",
    (name) => {
      expect(budgetName.safeParse(name).success).toBe(false);
    },
  );

  it("takes an ordinary name", () => {
    expect(budgetName.parse("team web (prod)")).toBe("team web (prod)");
  });
});

describe("createAccountId", () => {
  it("uses AWS_ACCOUNT_ID when it is 12 digits, with no call", async () => {
    const calls: string[][] = [];
    const id = createAccountId({ AWS_ACCOUNT_ID: " 123456789012 " }, async (a) => {
      calls.push([...a]);
      return {};
    });
    expect(await id()).toBe("123456789012");
    expect(calls).toEqual([]);
  });

  it("otherwise asks sts once and remembers the answer", async () => {
    const calls: string[][] = [];
    const id = createAccountId({ AWS_ACCOUNT_ID: "not-an-id" }, async (a) => {
      calls.push([...a]);
      return { Account: "210987654321" };
    });
    expect(await id()).toBe("210987654321");
    expect(await id()).toBe("210987654321");
    expect(calls).toEqual([["sts", "get-caller-identity"]]);
  });

  it("an sts answer that is not an account id is an error", async () => {
    const id = createAccountId({}, async () => ({ Account: "oops" }));
    await expect(id()).rejects.toThrow("could not determine the AWS account id");
  });
});
