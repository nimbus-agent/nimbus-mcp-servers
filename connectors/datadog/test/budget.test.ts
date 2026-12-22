import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  type FetchStub,
  type StubReply,
  stubFetch,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { budgetPreState, datadogBudget } from "../src/budget.ts";
import {
  BUDGET,
  budgetWith,
  configured,
  NOW,
  ORG_ID,
  paramsOf,
  toolsAt,
  USER_EMAIL,
  USER_ID,
} from "./fixtures.ts";

const DOLLAR = { family: "currency", id: 42, name: "dollar", scale_factor: 1 };
const WITH_COSTS = budgetWith({
  costs: { actual: 850.25, amount: 700, forecast: 1100.5 },
  costs_unit: DOLLAR,
  entries: [
    {
      month: 202612,
      amount: 700,
      tag_filters: [{ tag_key: "service", tag_value: "ec2" }],
      costs: { actual: 425.5, amount: 700, forecast: 550.25 },
    },
  ],
});

let http: FetchStub | undefined;

/** `plain` for a read without parameters, `costs` for one that asks for actual spend. */
function serve(plain: StubReply, costs: StubReply = plain): FetchStub {
  http?.restore();
  http = stubFetch((req) => (req.url.includes("actual=true") ? costs : plain));
  return http;
}

const wrap = (data: unknown, meta?: unknown) =>
  JSON.stringify({ data, ...(meta === undefined ? {} : { meta }) });

const get = (nowMs: number = NOW) =>
  configured(() => toolsAt(nowMs).callJson("datadog_budget_get", { budgetId: "b_1" }));

beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
});

afterEach(() => {
  resetConnectorModeForTests();
  http?.restore();
  http = undefined;
});

describe("datadogBudget", () => {
  it("maps a budget with its costs", () => {
    expect(datadogBudget(WITH_COSTS, undefined, NOW)).toEqual({
      id: "b_1",
      name: "my budget",
      type: "COST",
      period: "MONTHLY",
      limit: 700,
      unit: "dollar",
      currency: null,
      actualSpend: 850.25,
      forecastedSpend: 1100.5,
      startDate: "2026-12-01",
      endDate: "2027-01-31",
      metricsQuery: "aws.cost.amortized{service:ec2} by {service}",
      startMonth: "2026-12",
      endMonth: "2027-01",
      totalAmount: 1000,
      entries: [
        {
          month: "2026-12",
          amount: 700,
          tags: { service: "ec2" },
          actual: 425.5,
          forecast: 550.25,
        },
      ],
      entriesSkipped: 0,
      costError: null,
    });
  });

  it("adds up only this month's entries as the limit", () => {
    expect(datadogBudget(BUDGET, undefined, NOW)?.limit).toBe(700);
    expect(datadogBudget(BUDGET, undefined, Date.UTC(2027, 0, 5))?.limit).toBe(300);
    expect(datadogBudget(BUDGET, undefined, Date.UTC(2027, 5, 5))?.limit).toBeNull();
  });

  it("says null for the limit when one of this month's amounts cannot be read", () => {
    const raw = budgetWith({
      entries: [
        { month: 202612, amount: 5 },
        { month: 202612, amount: "x" },
      ],
    });
    expect(datadogBudget(raw, undefined, NOW)?.limit).toBeNull();
  });

  it("drops and counts an entry whose month is not one", () => {
    const raw = budgetWith({
      entries: [
        { month: 202501, amount: 1 },
        { month: 202513, amount: 2 },
      ],
    });
    expect(datadogBudget(raw, undefined, NOW)).toMatchObject({
      entries: [{ month: "2025-01", amount: 1, tags: {} }],
      entriesSkipped: 1,
    });
  });

  it("says null for an entry's tags it cannot read, not that it has none", () => {
    const raw = budgetWith({
      entries: [{ month: 202612, amount: 1, tag_filters: [{ tag_key: "a" }] }],
    });
    expect(datadogBudget(raw, undefined, NOW)?.entries[0]?.tags).toBeNull();
  });

  it("is null without an id or a name", () => {
    expect(datadogBudget({ ...BUDGET, id: undefined }, undefined, NOW)).toBeNull();
    expect(datadogBudget(budgetWith({ name: "" }), undefined, NOW)).toBeNull();
  });
});

describe("budgetPreState", () => {
  it("keeps what a restore needs, and no person, organization or spend", () => {
    const state = budgetPreState({ ...WITH_COSTS });
    expect(state).toEqual({
      id: "b_1",
      name: "my budget",
      metrics_query: "aws.cost.amortized{service:ec2} by {service}",
      start_month: 202612,
      end_month: 202701,
      total_amount: 1000,
      entries: [
        {
          month: 202612,
          amount: 700,
          tag_filters: [{ tag_key: "service", tag_value: "ec2" }],
        },
      ],
    });
  });
});

describe("datadog_budget_list", () => {
  it("lists budgets, counting the unreadable, and names nobody", async () => {
    const { entries: _entries, ...attributes } = BUDGET.attributes;
    const stub = serve(wrap([{ ...BUDGET, attributes }, { type: "budget" }]));
    const answer = await configured(() => toolsAt().callJson("datadog_budget_list", {}));
    expect(new URL(stub.only.url).pathname).toBe("/api/v2/cost/budgets");
    expect(answer).toMatchObject({
      items: [{ id: "b_1", limit: null, totalAmount: 1000, entries: [] }],
      skipped: 1,
    });
    for (const secret of [USER_ID, USER_EMAIL, String(ORG_ID)]) {
      expect(JSON.stringify(answer)).not.toContain(secret);
    }
  });
});

describe("datadog_budget_get", () => {
  it("reads again for this month's spend, December included", async () => {
    const stub = serve(wrap(BUDGET), wrap(WITH_COSTS));
    const answer = await get();
    expect(answer).toMatchObject({ id: "b_1", actualSpend: 850.25, forecastedSpend: 1100.5 });
    expect(stub.calls).toHaveLength(2);
    expect(new URL(stub.calls[0]?.url ?? "").search).toBe("");
    expect(Object.fromEntries(paramsOf(stub.calls[1]))).toEqual({
      actual: "true",
      forecast: "true",
      start: String(Date.UTC(2026, 11, 1)),
      end: String(Date.UTC(2027, 0, 1)),
    });
  });

  it("asks for no spend once the budget has ended", async () => {
    const stub = serve(wrap(BUDGET));
    const answer = await get(Date.UTC(2027, 1, 1));
    expect(answer).toMatchObject({ actualSpend: null, forecastedSpend: null });
    expect(stub.calls).toHaveLength(1);
  });

  it("passes on why Datadog could not read the spend", async () => {
    serve(wrap(BUDGET), wrap(BUDGET, { error: "No cost data yet." }));
    expect(await get()).toMatchObject({ costError: "No cost data yet.", actualSpend: null });
  });

  it("still answers with the budget when its spend cannot be read", async () => {
    serve(wrap(BUDGET), { status: 400, body: "bad window" });
    expect(await get()).toMatchObject({
      id: "b_1",
      limit: 700,
      actualSpend: null,
      costError: expect.stringContaining("Datadog 400"),
    });
  });

  it("names an unknown budget", async () => {
    serve({ status: 404, body: "{}" });
    await expect(get()).rejects.toThrow("no Datadog budget b_1");
  });

  it("refuses an id that could leave its path", async () => {
    const stub = serve(wrap(BUDGET));
    await expect(
      configured(() => toolsAt().callJson("datadog_budget_get", { budgetId: "../budgets" })),
    ).rejects.toThrow("a Datadog id");
    expect(stub.calls).toHaveLength(0);
  });
});
