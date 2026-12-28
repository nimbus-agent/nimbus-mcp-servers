import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { FetchStub, StubReply } from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import {
  BUDGET_ID,
  BUDGETS_URL,
  bodyOf,
  call,
  calls,
  json,
  ORG,
  PERSON,
  queryOf,
  RAW_BUDGET,
  serveCost,
  standalone,
} from "./fixtures.ts";

const ONE_URL = `${BUDGETS_URL}/${BUDGET_ID}`;
const budgetId = BUDGET_ID;

let http: FetchStub | undefined;
/** Serves `stored` for the one budget and `reply` for a change of it. */
function answer(stored: unknown = RAW_BUDGET, reply: StubReply = { status: 200, body: "" }) {
  http?.restore();
  http = serveCost((req) => {
    if (req.method !== "GET") return reply;
    return req.url === ONE_URL ? json(stored) : undefined;
  });
  return http;
}
const sent = (stub: FetchStub) => calls(stub).filter((c) => c.method !== "GET");

beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
});
afterEach(() => {
  resetConnectorModeForTests();
  http?.restore();
  http = undefined;
});

describe("budget reads", () => {
  it("lists budgets without who made them", async () => {
    const { segments: _, ...listed } = RAW_BUDGET;
    http = serveCost(() => json({ values: [listed, { name: "no id" }] }));
    expect(await call("flexera_budget_list")).toEqual({
      items: [
        {
          id: BUDGET_ID,
          name: "2026 Q4",
          metric: RAW_BUDGET.metric,
          dimensions: ["vendor"],
          startMonth: "2026-10",
          endMonth: "2026-12",
        },
      ],
      skipped: 1,
    });
  });

  it("gives one whole, with this month's total as its limit", async () => {
    answer();
    const budget = await call("flexera_budget_get", { budgetId });
    expect(budget).toEqual({
      id: BUDGET_ID,
      name: "2026 Q4",
      type: null,
      period: "MONTHLY",
      limit: 360,
      unit: null,
      currency: "EUR",
      actualSpend: null,
      forecastedSpend: null,
      startDate: "2026-10-01",
      endDate: "2026-12-31",
      metric: RAW_BUDGET.metric,
      dimensions: ["vendor"],
      yearMonths: RAW_BUDGET.yearMonths,
      filter: RAW_BUDGET.filter,
      segments: [RAW_BUDGET.segments[0], { ...RAW_BUDGET.segments[1], forecastAmounts: null }],
      segmentsLeftOut: 0,
    });
    expect(JSON.stringify(budget)).not.toContain(PERSON);
  });

  it("does not total a month with an amount it cannot read", async () => {
    answer({
      ...RAW_BUDGET,
      segments: [RAW_BUDGET.segments[0], { dimensionValues: ["GCP"], budgetAmounts: [1, 2] }],
    });
    expect(await call("flexera_budget_get", { budgetId })).toMatchObject({ limit: null });
  });

  it("cuts a long list of segments and says so", async () => {
    const segments = Array.from({ length: 203 }, (_, i) => ({
      dimensionValues: [String(i)],
      budgetAmounts: [1, 1, 1],
    }));
    answer({ ...RAW_BUDGET, segments });
    const budget = (await call("flexera_budget_get", { budgetId })) as { segments: unknown[] };
    expect(budget.segments).toHaveLength(200);
    expect(budget).toMatchObject({ segmentsLeftOut: 3, limit: 203 });
  });

  it("names a budget that is not there, and takes no path for an id", async () => {
    http = serveCost(() => ({ status: 404, body: "{}" }));
    await expect(call("flexera_budget_get", { budgetId })).rejects.toThrow(
      `no Flexera budget ${BUDGET_ID}`,
    );
    await expect(call("flexera_budget_get", { budgetId: "../x" })).rejects.toThrow("a budget id");
  });
});

describe("a reply about another budget", () => {
  it("is not shown as the budget asked for", async () => {
    http = serveCost(() => json({ ...RAW_BUDGET, id: "another-budget" }));
    await expect(call("flexera_budget_get", { budgetId: BUDGET_ID })).rejects.toThrow(
      `Flexera's reply is not budget ${BUDGET_ID}`,
    );
  });
});

describe("flexera_budget_report_get", () => {
  const row = (
    month: string,
    vendor: string,
    metrics: Record<string, unknown>,
    budgeted = true,
  ) => ({
    timestamp: `${month}-01T00:00:00Z`,
    dimensions: { vendor, tag_env: "", budgeted },
    metrics,
  });
  const report = (values: unknown[], extra: Record<string, unknown> = { isPartial: false }) => {
    http?.restore();
    http = serveCost(() => json({ values, ...extra }));
    return http;
  };
  const query = (stub: FetchStub) =>
    queryOf(calls(stub).find((c) => c.url.startsWith(`${ONE_URL}/report?`)));

  it("compares this month's spend with the budget", async () => {
    const stub = report([
      row("2026-12", "AWS", {
        budgetAmount: 100,
        forecastAmount: 90,
        spendAmount: 120,
        spendMinusForecast: 30,
      }),
      row("2026-12", "OCI", { spendAmount: 5 }, false),
      { dimensions: {}, metrics: {} },
      row("2026-12", "GCP", { spendAmount: "7" }),
    ]);
    expect(await call("flexera_budget_report_get", { budgetId })).toEqual({
      items: [
        {
          month: "2026-12",
          budgeted: true,
          budget: 100,
          forecast: 90,
          spend: 120,
          spendMinusForecast: 30,
          groups: [
            { name: "vendor", value: "AWS" },
            { name: "tag:env", value: null },
          ],
        },
        {
          month: "2026-12",
          budgeted: false,
          budget: null,
          forecast: null,
          spend: 5,
          spendMinusForecast: null,
          groups: [
            { name: "vendor", value: "OCI" },
            { name: "tag:env", value: null },
          ],
        },
      ],
      totals: { budget: 100, forecast: 90, spend: 125, spendMinusForecast: 30 },
      itemsLeftOut: 0,
      skipped: 2,
      currency: "EUR",
      startMonth: "2026-12",
      endMonth: "2026-12",
      isPartial: false,
      partialReason: null,
    });
    expect(query(stub).toString()).toBe("startAt=2026-12&endAt=2027-01&summarized=false");
  });

  it("sends the months, dimensions and rows asked for", async () => {
    const stub = report([]);
    await call("flexera_budget_report_get", {
      budgetId,
      startMonth: "2025-01",
      endMonth: "2026-12",
      groupBy: ["vendor", "tag:env"],
      budgeted: false,
      summarized: true,
    });
    const sentQuery = query(stub);
    expect(sentQuery.getAll("dimensions")).toEqual(["vendor", "tag_env"]);
    expect(sentQuery.get("filter")).toBe("budgeted eq false");
    expect(sentQuery.get("summarized")).toBe("true");
    expect(sentQuery.get("startAt")).toBe("2025-01");
  });

  it.each([
    [{ startMonth: "2026-10" }, "2026-10", "2027-01"],
    [{ startMonth: "2027-03" }, "2027-03", "2027-04"],
    [{ endMonth: "2026-10" }, "2026-10", "2026-11"],
    [{ endMonth: "2027-02" }, "2026-12", "2027-03"],
  ])("fills in the other month of %p", async (args, startAt, endAt) => {
    const stub = report([]);
    await call("flexera_budget_report_get", { budgetId, ...args });
    expect(query(stub).get("startAt")).toBe(startAt);
    expect(query(stub).get("endAt")).toBe(endAt);
  });

  it("totals every row, also those it leaves out, and says when Flexera hid some", async () => {
    report(
      Array.from({ length: 501 }, (_, i) => row("2026-12", String(i), { spendAmount: 2 })),
      { isPartial: true, partialReason: "Access restricted" },
    );
    expect(await call("flexera_budget_report_get", { budgetId })).toMatchObject({
      totals: { spend: 1002, budget: null },
      itemsLeftOut: 1,
      isPartial: true,
      partialReason: "Access restricted",
    });
  });

  it.each([
    [{ startMonth: "2026-12", endMonth: "2026-11" }, "endMonth may not be before startMonth"],
    [{ startMonth: "2024-12", endMonth: "2026-12" }, "more than 24 months"],
    [{ startMonth: "2026-13" }, "a month as YYYY-MM"],
  ])("refuses %p", async (args, message) => {
    const stub = report([]);
    await expect(call("flexera_budget_report_get", { budgetId, ...args })).rejects.toThrow(message);
    expect(stub.calls).toHaveLength(0);
  });
});

const CREATE = {
  name: "Platform",
  metric: "BilledCost",
  dimensions: ["vendor", "tag:env"],
  yearMonths: ["2027-01", "2027-02"],
  segments: [
    { dimensionValues: ["AWS", "prod"], budgetAmounts: [10, 0], forecastAmounts: [9, 9] },
    { dimensionValues: ["AWS", ""], budgetAmounts: [1, 2] },
  ],
  filters: { "!service": ["Tax"] },
};

describe("flexera_budget_create", () => {
  it("sends the budget in Flexera's form", async () => {
    const stub = answer(undefined, { status: 201, body: JSON.stringify(RAW_BUDGET) });
    expect(await call("flexera_budget_create", CREATE)).toEqual({ ok: true, budgetId });
    const [post] = sent(stub);
    expect(post).toMatchObject({ method: "POST", url: BUDGETS_URL });
    expect(bodyOf(post)).toEqual({
      name: "Platform",
      metric: "BilledCost",
      dimensions: ["vendor", "tag_env"],
      yearMonths: CREATE.yearMonths,
      segments: CREATE.segments,
      filter: { type: "not", expression: { type: "equal", dimension: "service", value: "Tax" } },
    });
  });

  it("makes a budget without dimensions, and says when the reply names none", async () => {
    const stub = answer(undefined, { status: 201, body: "{}" });
    await expect(
      call("flexera_budget_create", {
        name: "All",
        yearMonths: ["2027-01"],
        segments: [{ dimensionValues: [], budgetAmounts: [5] }],
      }),
    ).rejects.toThrow("look in flexera_budget_list before retrying");
    expect(bodyOf(sent(stub)[0])).toEqual({
      name: "All",
      metric: "cost_amortized_unblended_adj",
      dimensions: [],
      yearMonths: ["2027-01"],
      segments: [{ dimensionValues: [], budgetAmounts: [5] }],
    });
  });

  const [first] = CREATE.segments;
  it.each([
    [{ yearMonths: ["2027-02", "2027-01"] }, "ascending"],
    [{ yearMonths: ["2027-01", "2027-01"] }, "ascending"],
    [{ segments: [first, first] }, "twice"],
    [{ segments: [{ ...first, dimensionValues: ["AWS"] }] }, "one value per dimension"],
    [{ segments: [{ ...first, budgetAmounts: [1] }] }, "one amount per month"],
    [{ segments: [{ ...first, forecastAmounts: [1] }] }, "one amount per month"],
    [{ segments: [{ ...first, budgetAmounts: [1.5, 1] }] }, "a whole amount"],
    [{ filters: { billing_center_id: ["x"] } }, "cannot filter by billing_center_id"],
  ])("refuses %p before any request", async (args, message) => {
    const stub = answer();
    await expect(call("flexera_budget_create", { ...CREATE, ...args })).rejects.toThrow(message);
    expect(stub.calls).toHaveLength(0);
  });
});

describe("flexera_budget_update", () => {
  const update = (args: Record<string, unknown>) =>
    call("flexera_budget_update", { budgetId, ...args });
  const STORED = {
    name: RAW_BUDGET.name,
    metric: RAW_BUDGET.metric,
    dimensions: RAW_BUDGET.dimensions,
    yearMonths: RAW_BUDGET.yearMonths,
    segments: RAW_BUDGET.segments,
    filter: RAW_BUDGET.filter,
  };

  it("sends everything stored back when only the name changes", async () => {
    const stub = answer();
    expect(await update({ name: "Renamed" })).toEqual({ ok: true, budgetId });
    expect(sent(stub)[0]).toMatchObject({ method: "PUT", url: ONE_URL });
    expect(bodyOf(sent(stub)[0])).toEqual({ ...STORED, name: "Renamed" });
  });

  it("sends back a field it does not know", async () => {
    const stub = answer({ ...RAW_BUDGET, rollover: true });
    await update({ name: "Renamed" });
    expect(bodyOf(sent(stub)[0])).toEqual({ ...STORED, name: "Renamed", rollover: true });
  });

  it("changes one month of one segment and adds a whole new one", async () => {
    const stub = answer();
    await update({
      amounts: [
        { dimensionValues: ["AWS"], month: "2026-11", amount: 7 },
        ...RAW_BUDGET.yearMonths.map((month, i) => ({
          dimensionValues: ["OCI"],
          month,
          amount: i,
        })),
      ],
    });
    expect(bodyOf(sent(stub)[0])["segments"]).toEqual([
      { ...RAW_BUDGET.segments[0], budgetAmounts: [100.25, 7, 120] },
      RAW_BUDGET.segments[1],
      { dimensionValues: ["OCI"], budgetAmounts: [0, 1, 2] },
    ]);
  });

  it.each([
    [{}, "give a name or amounts"],
    [
      {
        amounts: [
          { dimensionValues: ["AWS"], month: "2026-11", amount: 1 },
          { dimensionValues: ["AWS"], month: "2026-11", amount: 2 },
        ],
      },
      "twice",
    ],
  ])("refuses %p before any request", async (args, message) => {
    const stub = answer();
    await expect(update(args)).rejects.toThrow(message);
    expect(stub.calls).toHaveLength(0);
  });

  const amount = { dimensionValues: ["AWS"], month: "2026-11", amount: 1 };
  it.each([
    [{ ...amount, month: "2027-01" }, "2027-01 is not a month of this budget"],
    [{ ...amount, dimensionValues: ["AWS", "x"] }, "one value per dimension"],
    [{ ...amount, dimensionValues: ["OCI"] }, "a new segment needs an amount for every month"],
  ])("refuses %p against the stored budget", async (entry, message) => {
    const stub = answer();
    await expect(update({ amounts: [entry] })).rejects.toThrow(message);
    expect(sent(stub)).toHaveLength(0);
  });

  it.each([
    ["no segments", { segments: undefined }],
    [
      "an amount that is no number",
      { segments: [{ dimensionValues: ["A"], budgetAmounts: [1, 2, "3"] }] },
    ],
    ["too few amounts", { segments: [{ dimensionValues: ["A"], budgetAmounts: [1] }] }],
    ["a segment twice", { segments: [RAW_BUDGET.segments[0], RAW_BUDGET.segments[0]] }],
    ["a month twice", { yearMonths: ["2026-10", "2026-10", "2026-12"] }],
    ["no metric", { metric: null }],
  ])("writes nothing over a stored budget with %s", async (_name, broken) => {
    const stub = answer({ ...RAW_BUDGET, ...broken });
    await expect(update({ name: "x" })).rejects.toThrow("cannot be read exactly");
    expect(sent(stub)).toHaveLength(0);
  });

  it("refuses to grow past 2000 segments", async () => {
    const segments = Array.from({ length: 2000 }, (_, i) => ({
      dimensionValues: [String(i)],
      budgetAmounts: [1],
    }));
    const stub = answer({ ...RAW_BUDGET, yearMonths: ["2026-12"], segments });
    await expect(
      update({ amounts: [{ dimensionValues: ["new"], month: "2026-12", amount: 1 }] }),
    ).rejects.toThrow("2000 segments");
    expect(sent(stub)).toHaveLength(0);
  });

  it("takes turns, so that two changes at once both last", async () => {
    let stored: Record<string, unknown> = { ...RAW_BUDGET };
    http = serveCost((req) => {
      if (req.method !== "PUT") return json(stored);
      stored = { ...stored, ...bodyOf(req) };
      return { status: 200, body: "" };
    });
    // One set of tools: turns are kept per registration.
    const { configured, toolsAt } = await import("./fixtures.ts");
    const tools = toolsAt();
    await configured(() =>
      Promise.all([
        tools.callJson("flexera_budget_update", { budgetId, name: "Renamed" }),
        tools.callJson("flexera_budget_update", { budgetId, amounts: [amount] }),
      ]),
    );
    expect(stored).toMatchObject({
      name: "Renamed",
      segments: [{ budgetAmounts: [100.25, 1, 120] }, RAW_BUDGET.segments[1]],
    });
  });
});

describe("flexera_budget_delete", () => {
  it("reads the budget first, then deletes it", async () => {
    const stub = answer();
    expect(await call("flexera_budget_delete", { budgetId })).toEqual({ ok: true, budgetId });
    expect(calls(stub).map((c) => `${c.method} ${c.url}`)).toEqual([
      `GET ${ONE_URL}`,
      `DELETE ${ONE_URL}`,
    ]);
  });

  it("deletes nothing when there is no such budget", async () => {
    http = serveCost(() => ({ status: 404, body: "{}" }));
    await expect(call("flexera_budget_delete", { budgetId })).rejects.toThrow("no Flexera budget");
    expect(sent(http)).toHaveLength(0);
  });
});

describe("the budget writes in standalone mode", () => {
  beforeEach(() => {
    resetConnectorModeForTests();
    setConnectorMode("standalone");
  });

  it.each([
    ["flexera_budget_update", { budgetId, name: "x" }],
    ["flexera_budget_delete", { budgetId }],
  ])("%s records the budget as it was, without people", async (tool, args) => {
    answer();
    const { answer: done, audit } = await standalone(`budget:${budgetId}`, tool, args);
    expect(done).toEqual({ ok: true, budgetId });
    const log = JSON.stringify(audit);
    expect(log).toContain("100.25");
    expect(log).toContain('"service"');
    expect(log).not.toContain(PERSON);
  });

  it("a create needs its organization in scope", async () => {
    answer(undefined, { status: 201, body: JSON.stringify(RAW_BUDGET) });
    const { answer: done } = await standalone(`org:${ORG}`, "flexera_budget_create", CREATE);
    expect(done).toEqual({ ok: true, budgetId });
  });
});
