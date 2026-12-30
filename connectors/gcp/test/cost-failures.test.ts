/** What the gcp cost tools answer when Google refuses a call or a reply is not the expected one. */

import { describe, expect, test } from "bun:test";
import { setConnectorMode } from "../../../shared/connector-mode.ts";
import { partitionOf } from "../src/billing-export.ts";
import { budgetRefusal, createBudgetBody, toBudget } from "../src/budgets.ts";
import { toRecommendation } from "../src/recommender.ts";
import { ACCT, google, PROJECT, TABLE, text, useGcpTools } from "./gcp-harness.ts";

const { tools } = useGcpTools(() => setConnectorMode("gateway"));

const BUDGET = `billingAccounts/${ACCT}/budgets/b-1`;
const RECOMMENDATION = `projects/${PROJECT}/locations/global/recommenders/google.compute.IdleResourceRecommender/recommendations/r-1`;
const THROTTLED = "Google is throttling these requests (429):";

const call = (tool: string, args: Record<string, unknown>) => text(() => tools().call(tool, args));

describe("a throttled call", () => {
  test("says how long to wait when Google does", async () => {
    google(() => ({ status: 429, body: "", headers: { "retry-after": "7" } }));
    expect(await call("gcp_budget_list", { billingAccountId: ACCT })).toBe(
      `${THROTTLED} try again in 7 seconds`,
    );
  });

  test("says to try later when Google does not", async () => {
    google(() => ({ status: 429, body: "" }));
    expect(await call("gcp_budget_get", { budget: BUDGET })).toBe(`${THROTTLED} try again later`);
  });
});

describe("a write Google fails for another reason than a conflict", () => {
  test("a budget update passes the failure on", async () => {
    google((req) =>
      req.method === "PATCH" ? { status: 500, body: "boom" } : JSON.stringify({ etag: "e1" }),
    );
    expect(await call("gcp_budget_update", { budget: BUDGET, displayName: "n" })).toContain(
      "500: boom",
    );
  });

  test("a mark passes the failure on", async () => {
    google((req) =>
      req.method === "POST"
        ? { status: 500, body: "boom" }
        : JSON.stringify({ etag: "e1", stateInfo: { state: "ACTIVE" } }),
    );
    expect(
      await call("gcp_recommendation_mark_claimed", { recommendation: RECOMMENDATION }),
    ).toContain("500: boom");
  });
});

describe("records that are not what was asked for", () => {
  test("a budget that is not an object has no etag to update with", async () => {
    google(() => "[]");
    expect(await call("gcp_budget_update", { budget: BUDGET, displayName: "n" })).toContain(
      "without an etag",
    );
  });

  test("a recommendation that is not an object is in an unknown state", async () => {
    google(() => "[]");
    expect(
      await call("gcp_recommendation_mark_claimed", { recommendation: RECOMMENDATION }),
    ).toContain("in an unknown state");
  });

  test("a recommendation that comes back without a name is an error", async () => {
    google(() => "{}");
    expect(await call("gcp_recommendation_get", { recommendation: RECOMMENDATION })).toBe(
      `the recommendation ${RECOMMENDATION} came back without a name`,
    );
  });
});

describe("a billing export query Google fails", () => {
  const query = { exportTable: TABLE };

  test("on the table's metadata", async () => {
    google(() => ({ status: 500, body: "meta boom" }));
    expect(await call("gcp_cost_list", query)).toContain("500: meta boom");
  });

  test("on the query itself", async () => {
    google((req) => (req.method === "POST" ? { status: 500, body: "query boom" } : "{}"));
    expect(await call("gcp_cost_list", query)).toContain("500: query boom");
  });

  test("on a poll", async () => {
    google((req) =>
      req.method === "POST"
        ? JSON.stringify({ jobComplete: false, jobReference: { jobId: "job_1" } })
        : "{}",
    );
    const started = JSON.parse(await call("gcp_cost_list", query)) as { nextCursor: string };
    google(() => ({ status: 500, body: "poll boom" }));
    expect(await call("gcp_cost_list", { ...query, cursor: started.nextCursor })).toContain(
      "500: poll boom",
    );
  });

  test("by leaving a query unfinished with no job to poll", async () => {
    google((req) => (req.method === "POST" ? JSON.stringify({ jobComplete: false }) : "{}"));
    expect(await call("gcp_cost_list", query)).toContain("returned no job id to poll");
  });

  test("by naming a next page but no job to read it from", async () => {
    const fields = [{ name: "usage_day" }, { name: "currency_code" }, { name: "amount_sum" }];
    google((req) =>
      req.method === "POST"
        ? JSON.stringify({ jobComplete: true, pageToken: "p2", schema: { fields } })
        : "{}",
    );
    expect(JSON.parse(await call("gcp_cost_list", query))).toMatchObject({ nextCursor: null });
  });
});

describe("the reply readers", () => {
  test("a partitioned table whose schema lists no fields is read as unpartitioned", () => {
    expect(partitionOf({ timePartitioning: { field: "usage_start_time" } })).toEqual({
      kind: "none",
    });
  });

  test("a budget date that is not a real day is null", () => {
    const budget = toBudget({
      name: BUDGET,
      budgetFilter: { customPeriod: { startDate: { year: 2026, month: 2, day: 30 } } },
    });
    expect(budget?.startDate).toBeNull();
  });

  test("a currency is refused without an amount", () => {
    expect(budgetRefusal({ displayName: "n", currency: "USD" }, "update")).toBe(
      "currency is given only with amount",
    );
  });

  test("an open-ended custom period sends no endDate", () => {
    const body = createBudgetBody({
      displayName: "n",
      lastPeriodAmount: true,
      customPeriod: { startDate: "2026-12-01" },
      thresholds: [{ percent: 50 }],
    });
    expect(body["budgetFilter"]).toEqual({
      customPeriod: { startDate: { year: 2026, month: 12, day: 1 } },
    });
  });

  test("a recommendation with a name of another shape has no account or recommender", () => {
    expect(toRecommendation({ name: "odd" })).toMatchObject({
      id: "odd",
      accountId: null,
      service: null,
    });
  });
});

describe("a billing-export query that times out", () => {
  test("is a read: it does not say anything may have been applied", async () => {
    google((req) => {
      if (req.method !== "POST") return "{}";
      throw new DOMException("The operation timed out.", "TimeoutError");
    });
    expect(await call("gcp_cost_list", { exportTable: TABLE })).toBe("The operation timed out.");
  });
});
