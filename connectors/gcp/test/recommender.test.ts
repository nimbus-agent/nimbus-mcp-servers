import { describe, expect, test } from "bun:test";
import { setConnectorMode } from "../../../shared/connector-mode.ts";
import { recommendationPage, toRecommendation } from "../src/recommender.ts";
import { DOC_REC, REC_NAME } from "./gcp-fixtures.ts";
import { ACCT, apiCalls, google, RECOMMENDER, text, useGcpTools } from "./gcp-harness.ts";

const { tools } = useGcpTools(() => setConnectorMode("gateway"));

const IDLE = "google.compute.instance.IdleResourceRecommender";
const SPEND = "google.cloudbilling.commitment.SpendBasedCommitmentRecommender";
const VM = "//compute.googleapis.com/projects/my-project/zones/us-central1-a/instances/vm-1";

describe("toRecommendation", () => {
  test("maps the documented shape to every field", () => {
    expect(toRecommendation(DOC_REC)).toEqual({
      id: REC_NAME,
      provider: "gcp",
      accountId: "my-project",
      service: IDLE,
      resource: VM,
      description: "Save cost by stopping Idle VM 'vm-1'.",
      type: "STOP_VM",
      category: "COST",
      saving: { amount: 42.5, period: "month", currency: "USD" },
      resourcesAffected: 1,
      createdAt: "2026-12-01T06:00:00Z",
      documentationUrl: null,
      status: "ACTIVE",
    });
  });

  test("a monthly cost of -41 is a saving of 41 a month; a year is a year; another duration is unknown", () => {
    const withCost = (duration: string) => ({
      ...DOC_REC,
      primaryImpact: {
        category: "COST",
        costProjection: { cost: { units: "-41", currencyCode: "USD" }, duration },
      },
    });
    expect(toRecommendation(withCost("2592000s"))?.saving).toEqual({
      amount: 41,
      period: "month",
      currency: "USD",
    });
    expect(toRecommendation(withCost("31536000s"))?.saving).toEqual({
      amount: 41,
      period: "year",
      currency: "USD",
    });
    expect(toRecommendation(withCost("86400s"))?.saving.amount).toBeNull();
    expect(
      toRecommendation({ ...DOC_REC, primaryImpact: { category: "COST" } })?.saving.amount,
    ).toBeNull();
  });

  test("a recommendation with no name is skipped and counted", () => {
    expect(
      recommendationPage({ recommendations: [DOC_REC, {}], nextPageToken: "nx" }),
    ).toMatchObject({
      nextCursor: "nx",
      skipped: 1,
    });
    expect(recommendationPage(null)).toEqual({ items: [], nextCursor: null, skipped: 0 });
  });
});

describe("recommendation read tools", () => {
  test("the list asks one recommender in one location, ACTIVE by default", async () => {
    const http = google(() => JSON.stringify({ recommendations: [DOC_REC] }));
    const out = JSON.parse(
      await text(() =>
        tools().call("gcp_cost_recommendation_list", {
          parent: "projects/my-project",
          location: "us-central1-a",
          recommender: IDLE,
        }),
      ),
    ) as { items: unknown[] };
    expect(out.items).toHaveLength(1);
    const url = new URL(apiCalls(http)[0]?.url ?? "");
    expect(url.pathname).toBe(
      `/v1/projects/my-project/locations/us-central1-a/recommenders/${IDLE}/recommendations`,
    );
    expect(url.search).toBe("?pageSize=50&filter=stateInfo.state%20%3D%20ACTIVE");
  });

  test("two states join with OR; the cursor is the page token", async () => {
    const http = google(() => JSON.stringify({ recommendations: [] }));
    await text(() =>
      tools().call("gcp_cost_recommendation_list", {
        parent: "projects/my-project",
        location: "global",
        recommender: IDLE,
        states: ["ACTIVE", "CLAIMED"],
        cursor: "p2",
      }),
    );
    const url = new URL(apiCalls(http)[0]?.url ?? "");
    expect(url.searchParams.get("filter")).toBe(
      "stateInfo.state = ACTIVE OR stateInfo.state = CLAIMED",
    );
    expect(url.searchParams.get("pageToken")).toBe("p2");
  });

  test("a billing account lists only the spend-based commitment recommender", async () => {
    let http = google(() => JSON.stringify({}));
    const msg = await text(() =>
      tools().call("gcp_cost_recommendation_list", {
        parent: `billingAccounts/${ACCT}`,
        location: "global",
        recommender: IDLE,
      }),
    );
    expect(msg).toContain(SPEND);
    expect(apiCalls(http)).toHaveLength(0);
    http = google(() => JSON.stringify({}));
    await text(() =>
      tools().call("gcp_cost_recommendation_list", {
        parent: `billingAccounts/${ACCT}`,
        location: "global",
        recommender: SPEND,
      }),
    );
    expect(new URL(apiCalls(http)[0]?.url ?? "").pathname).toBe(
      `/v1/billingAccounts/${ACCT}/locations/global/recommenders/${SPEND}/recommendations`,
    );
  });

  test("gcp_recommendation_get reads one; a 404 reads plainly", async () => {
    let http = google(() => JSON.stringify(DOC_REC));
    const out = JSON.parse(
      await text(() => tools().call("gcp_recommendation_get", { recommendation: REC_NAME })),
    ) as { id: string };
    expect(out.id).toBe(REC_NAME);
    expect(apiCalls(http)[0]?.url).toBe(`${RECOMMENDER}/${REC_NAME}`);
    http = google(() => ({ status: 404, body: "{}" }));
    expect(
      await text(() => tools().call("gcp_recommendation_get", { recommendation: REC_NAME })),
    ).toBe(`no recommendation ${REC_NAME}`);
  });
});

describe("final review fixes", () => {
  test("C1: a listed recommendation named by project number maps, and can be read and marked", async () => {
    const num =
      "projects/123456789012/locations/us-central1-a/recommenders/google.compute.instance.IdleResourceRecommender/recommendations/rec-9";
    expect(toRecommendation({ ...DOC_REC, name: num })).toMatchObject({
      accountId: "123456789012",
      service: IDLE,
    });
    const http = google((req) =>
      req.method === "GET"
        ? JSON.stringify({ ...DOC_REC, name: num })
        : JSON.stringify({ ...DOC_REC, name: num, stateInfo: { state: "CLAIMED" } }),
    );
    expect(
      JSON.parse(await text(() => tools().call("gcp_recommendation_get", { recommendation: num }))),
    ).toMatchObject({
      id: num,
    });
    expect(
      JSON.parse(
        await text(() => tools().call("gcp_recommendation_mark_claimed", { recommendation: num })),
      ),
    ).toEqual({ ok: true, recommendation: num, state: "CLAIMED" });
    expect(apiCalls(http).map((c) => c.method)).toEqual(["GET", "GET", "POST"]);
  });
});
