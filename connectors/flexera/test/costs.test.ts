import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { FetchStub, StubReply } from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import {
  bodyOf,
  CENTERS,
  call,
  calls,
  json,
  NOW,
  OPTIMA,
  ORG,
  serve,
  serveCost,
} from "./fixtures.ts";

const COST_URL = `${OPTIMA}/bill-analysis/orgs/${ORG}/costs/aggregated`;
const METRIC = "cost_amortized_unblended_adj";
const DAY = 86_400_000;

const row = (day: string, amount: unknown, dimensions: Record<string, unknown> = {}) => ({
  timestamp: `${day}T00:00:00Z`,
  dimensions,
  metrics: { [METRIC]: amount },
});

let http: FetchStub | undefined;

const costs = (rows: unknown[], extra: Record<string, unknown> = {}): FetchStub => {
  http = serveCost((req) => (req.url === COST_URL ? json({ rows, ...extra }) : undefined));
  return http;
};
const queryIn = (stub: FetchStub) => bodyOf(calls(stub).find((c) => c.url === COST_URL));

beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
});

afterEach(() => {
  resetConnectorModeForTests();
  http?.restore();
  http = undefined;
});

describe("flexera_cost_list", () => {
  it("asks for the last 30 days of the top visible billing centers", async () => {
    const stub = costs([row("2026-12-01", 12.5)]);
    expect(await call("flexera_cost_list")).toEqual({
      items: [{ date: "2026-12-01", amount: 12.5, currency: "EUR", groups: [] }],
      nextCursor: null,
      skipped: 0,
      groupsLeftOut: 0,
      amountLeftOut: 0,
      metric: METRIC,
      from: "2026-11-22",
      to: "2026-12-23",
      rowsTruncated: false,
      stillLoading: false,
    });
    expect(queryIn(stub)).toEqual({
      billing_center_ids: ["bc-root", "bc-lab"],
      dimensions: [],
      metrics: [METRIC],
      granularity: "day",
      start_at: "2026-11-22",
      end_at: "2026-12-23",
      limit: 100_000,
    });
  });

  it("does not read the billing centers when they are given", async () => {
    const stub = costs([]);
    await call("flexera_cost_list", { billingCenterIds: ["bc-web"] });
    expect(queryIn(stub)["billing_center_ids"]).toEqual(["bc-web"]);
    expect(calls(stub).some((c) => c.url.endsWith("/billing_centers"))).toBe(false);
  });

  it("groups in the order asked, names tags the kit's way, and shows a blank value as null", async () => {
    const stub = costs([
      row("2026-12-01", 1, { vendor: "AWS", tag_env: "prod" }),
      row("2026-12-02", 2, { vendor: "AWS", tag_env: "" }),
    ]);
    const page = await call("flexera_cost_list", { groupBy: ["tag:env", "vendor"] });
    expect(queryIn(stub)["dimensions"]).toEqual(["tag_env", "vendor"]);
    expect(page).toMatchObject({
      items: [
        {
          amount: 2,
          groups: [
            { name: "tag:env", value: null },
            { name: "vendor", value: "AWS" },
          ],
        },
        { amount: 1, groups: [{ name: "tag:env", value: "prod" }, { name: "vendor" }] },
      ],
    });
  });

  it("keeps the largest groups and totals the rest", async () => {
    costs([
      row("2026-12-01", 5, { vendor: "GCP" }),
      row("2026-12-01", 9, { vendor: "AWS" }),
      row("2026-12-02", 3, { vendor: "GCP" }),
      row("2026-12-01", -20, { vendor: "Azure" }),
    ]);
    expect(await call("flexera_cost_list", { groupBy: ["vendor"], groupLimit: 1 })).toMatchObject({
      items: [{ amount: -20 }],
      groupsLeftOut: 2,
      amountLeftOut: 17,
    });
  });

  it("drops and counts a row it cannot read, never reading it as 0", async () => {
    costs([
      row("2026-12-01", null),
      row("2026-12-01", "7"),
      { dimensions: {}, metrics: { [METRIC]: 1 } },
      row("2026-12-02", 4),
    ]);
    expect(await call("flexera_cost_list")).toMatchObject({ items: [{ amount: 4 }], skipped: 3 });
  });

  it("sends filters as alternatives per key, all keys together, with ! as not", async () => {
    const stub = costs([]);
    await call("flexera_cost_list", {
      filters: { vendor: ["AWS", "GCP"], "!service": ["Tax"], "tag:env": ['it\'s "prod"'] },
    });
    expect(queryIn(stub)["filter"]).toEqual({
      type: "and",
      expressions: [
        {
          type: "or",
          expressions: [
            { type: "equal", dimension: "vendor", value: "AWS" },
            { type: "equal", dimension: "vendor", value: "GCP" },
          ],
        },
        { type: "not", expression: { type: "equal", dimension: "service", value: "Tax" } },
        { type: "equal", dimension: "tag_env", value: 'it\'s "prod"' },
      ],
    });
  });

  it("sends a single filter unwrapped", async () => {
    const stub = costs([]);
    await call("flexera_cost_list", { filters: { vendor: ["AWS"] } });
    expect(queryIn(stub)["filter"]).toEqual({ type: "equal", dimension: "vendor", value: "AWS" });
  });

  it("asks for whole months, 12 by default", async () => {
    const stub = costs([row("2026-02-01", 1)]);
    await call("flexera_cost_list", { granularity: "month" });
    expect(queryIn(stub)).toMatchObject({
      granularity: "month",
      start_at: "2026-01",
      end_at: "2027-01",
    });
  });

  it("takes exactly 24 months and 31 days, and no more", async () => {
    const stub = costs([]);
    const month = (sinceMs: number) =>
      call("flexera_cost_list", { granularity: "month", sinceMs, untilMs: Date.UTC(2026, 11, 1) });
    await month(Date.UTC(2024, 11, 5));
    expect(queryIn(stub)).toMatchObject({ start_at: "2024-12", end_at: "2026-12" });
    await expect(month(Date.UTC(2024, 10, 30))).rejects.toThrow("more than 24 months");
    const untilMs = Date.UTC(2026, 11, 1);
    await call("flexera_cost_list", { sinceMs: untilMs - 31 * DAY, untilMs });
    await expect(
      call("flexera_cost_list", { sinceMs: untilMs - 31 * DAY - 1, untilMs }),
    ).rejects.toThrow("may not exceed 31 days");
  });

  it("says when Flexera cut the rows or is still loading them", async () => {
    costs([row("2026-12-01", 1)], { rowsTruncated: true });
    expect(await call("flexera_cost_list")).toMatchObject({ rowsTruncated: true });
    http?.restore();
    http = serveCost(() => ({ status: 202, body: '{"rows":[]}' }));
    expect(await call("flexera_cost_list")).toMatchObject({ items: [], stillLoading: true });
  });

  it.each<[string, StubReply]>([
    ["refused", { status: 403, body: "no" }],
    ["not a code", json({ value: "Euro" })],
  ])("leaves the currency null when it is %s", async (_name, currency) => {
    http = serveCost(() => json({ rows: [row("2026-12-01", 1)] }), currency);
    expect(await call("flexera_cost_list")).toMatchObject({ items: [{ currency: null }] });
  });

  it("fails on a reply without rows, and with no billing center to ask for", async () => {
    http = serveCost(() => json({}));
    await expect(call("flexera_cost_list")).rejects.toThrow("no list of cost rows");
    http.restore();
    http = serve((req) => json(req.url.endsWith("/billing_centers") ? [] : {}));
    await expect(call("flexera_cost_list")).rejects.toThrow("shows this user no billing center");
  });

  it.each([
    [{ groupBy: ["vendor", "vendor"] }, "each dimension once"],
    [{ groupBy: ["tag:a", "tag_a"] }, "each dimension once"],
    [{ groupBy: ["a b"] }, "a dimension id from"],
    [{ filters: { billing_center_id: ["x"] } }, "cannot filter by billing_center_id"],
    [{ filters: { vendor: ["a\nb"] } }, "no control characters"],
    [{ billingCenterIds: ["../x"] }, "an id from flexera_billing_center_list"],
  ])("refuses %p", async (args, message) => {
    const stub = costs([]);
    await expect(call("flexera_cost_list", args)).rejects.toThrow(message);
    expect(stub.calls).toHaveLength(0);
  });
});

describe("the billing centers a query covers by default", () => {
  it("are not guessed when one of them cannot be read: no cost is asked for", async () => {
    const stub = serve((req) =>
      req.url.endsWith("/billing_centers") ? json([...CENTERS, { name: "no id" }]) : json({}),
    );
    http = stub;
    await expect(call("flexera_cost_list")).rejects.toThrow(
      "a Flexera billing center could not be read; name them in billingCenterIds",
    );
    expect(calls(stub).some((c) => c.url === COST_URL)).toBe(false);
  });
});

describe("what cost can be split and measured by", () => {
  it.each([
    ["flexera_cost_dimension_list", "dimensions", { id: "vendor", name: "Cloud", type: "x" }],
    ["flexera_cost_metric_list", "metrics", { id: METRIC, name: "Cost", type: "cost" }],
  ])("%s lists them", async (tool, key, item) => {
    http = serve(() => json({ [key]: [item, { name: "no id" }] }));
    expect(await call(tool)).toEqual({ items: [item], skipped: 1, stillLoading: false });
    expect(http.calls.at(-1)).toMatchObject({
      url: `${OPTIMA}/bill-analysis/orgs/${ORG}/costs/${key}`,
      headers: { "api-version": "0.1" },
    });
  });
});

describe("flexera_billing_center_list", () => {
  it("shows where each center sits in what this user can see", async () => {
    http = serve(() => json([...CENTERS, { name: "no id" }]));
    expect(await call("flexera_billing_center_list")).toEqual({
      items: [
        {
          id: "bc-root",
          name: "Company",
          description: "All of it",
          parentId: null,
          topLevel: true,
        },
        { id: "bc-web", name: "Web", description: null, parentId: "bc-root", topLevel: false },
        { id: "bc-lab", name: "Lab", description: null, parentId: "bc-gone", topLevel: true },
      ],
      skipped: 1,
      itemsLeftOut: 0,
    });
  });

  it("finds by name, whatever the case, and says how many it left out", async () => {
    http = serve(() =>
      json(
        Array.from({ length: 1002 }, (_, i) => ({ id: `b${String(i)}`, name: `Web ${String(i)}` })),
      ),
    );
    expect(await call("flexera_billing_center_list", { nameContains: "wEB 1001" })).toMatchObject({
      items: [{ id: "b1001" }],
    });
    const all = (await call("flexera_billing_center_list")) as { items: unknown[] };
    expect(all.items).toHaveLength(1000);
    expect(all).toMatchObject({ itemsLeftOut: 2 });
  });
});

describe("flexera_cost_anomaly_list", () => {
  const point = (date: string, value: number, anomalous = true, movingAverage: unknown = 10) => ({
    date: `${date}T00:00:00Z`,
    value,
    anomalous,
    annotations: { movingAverage, upperLimit: 14, lowerLimit: 6 },
  });
  const report = (data: unknown[], dimensions = { service: "EC2" }) => ({
    timeSeries: { dimensions, data },
  });
  const serveReport = (values: unknown[]) => {
    http = serveCost((req) =>
      req.url.endsWith("/anomalies/report") ? json({ values }) : undefined,
    );
    return http;
  };
  const reportIn = (stub: FetchStub) =>
    bodyOf(calls(stub).find((c) => c.url.endsWith("/anomalies/report")));

  it("asks for a daily report that ends before the days still being billed", async () => {
    const stub = serveReport([]);
    await call("flexera_cost_anomaly_list", { groupBy: ["service"], filters: { vendor: ["AWS"] } });
    expect(reportIn(stub)).toEqual({
      billingCenterIds: ["bc-root", "bc-lab"],
      dimensions: ["service"],
      metric: METRIC,
      granularity: "day",
      startAt: "2026-11-21",
      endAt: "2026-12-21",
      windowSize: 10,
      standardDeviations: 2,
      filter: { type: "equal", dimension: "vendor", value: "AWS" },
    });
  });

  it("gives only the anomalous days, furthest from the average first", async () => {
    serveReport([
      report([point("2026-12-01", 10, false), point("2026-12-02", 15)]),
      report([point("2026-12-03", 2)], { service: "S3" }),
    ]);
    expect(await call("flexera_cost_anomaly_list", { groupBy: ["service"] })).toMatchObject({
      items: [
        {
          date: "2026-12-03",
          amount: 2,
          currency: "EUR",
          movingAverage: 10,
          upperLimit: 14,
          lowerLimit: 6,
          difference: -8,
          groups: [{ name: "service", value: "S3" }],
        },
        { date: "2026-12-02", difference: 5, groups: [{ name: "service", value: "EC2" }] },
      ],
      itemsLeftOut: 0,
      skipped: 0,
    });
  });

  it("says what it left out and what it could not read", async () => {
    serveReport([
      report([
        point("2026-12-01", 20),
        point("2026-12-02", 30, true, null),
        { ...point("2026-12-03", 1), value: "x" },
      ]),
    ]);
    expect(await call("flexera_cost_anomaly_list", { limit: 1 })).toMatchObject({
      items: [{ date: "2026-12-01" }],
      itemsLeftOut: 1,
      skipped: 1,
    });
    expect(await call("flexera_cost_anomaly_list", { limit: 5 })).toMatchObject({
      items: [
        { date: "2026-12-01" },
        { date: "2026-12-02", movingAverage: null, difference: null },
      ],
    });
  });

  it("takes the window it is given, up to 31 days", async () => {
    const stub = serveReport([]);
    await call("flexera_cost_anomaly_list", { sinceMs: NOW - 2 * DAY, untilMs: NOW });
    expect(reportIn(stub)).toMatchObject({
      startAt: "2026-12-20",
      endAt: "2026-12-23",
    });
    await expect(call("flexera_cost_anomaly_list", { sinceMs: NOW - 40 * DAY })).rejects.toThrow(
      "may not exceed 31 days",
    );
  });
});
