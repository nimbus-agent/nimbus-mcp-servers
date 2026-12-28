import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  type CapturedTools,
  captureTools,
  type FetchStub,
  type StubReply,
  stubFetch,
  withEnv,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { registerCloudzeroToolsWith } from "../src/tools.ts";
import {
  API_KEY,
  BASE,
  BUDGET,
  budgets,
  INSIGHT,
  insights,
  pagination,
  RECOMMENDATION,
  recommendations,
} from "./fixtures.ts";

beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
});

afterEach(() => {
  resetConnectorModeForTests();
});

let http: FetchStub | undefined;

afterEach(() => {
  http?.restore();
  http = undefined;
});

/** 2026-12-22T10:00:00Z */
const NOW = Date.UTC(2026, 11, 22, 10);
let tools: CapturedTools;

beforeEach(() => {
  tools = captureTools((server: never) => registerCloudzeroToolsWith(server, { now: () => NOW }));
});

function serve(reply: StubReply): FetchStub {
  http = stubFetch(reply);
  return http;
}

function call(name: string, args: Record<string, unknown>, testKey?: string) {
  return withEnv({ CLOUDZERO_API_KEY: API_KEY, CLOUDZERO_TEST_KEY: testKey }, () =>
    tools.callJson(name, args),
  );
}

function notFound(): StubReply {
  return { status: 404, body: JSON.stringify({ error: { message: "not found", type: "x" } }) };
}

describe("cloudzero_budget_list", () => {
  it("asks for the current spend, pages, and maps each budget", async () => {
    const stub = serve(JSON.stringify(budgets(BUDGET, { name: "no id" })));
    const answer = await call("cloudzero_budget_list", { limit: 10, cursor: "abc=" });
    const url = new URL(stub.only.url);
    expect(url.pathname).toBe("/v2/budgets");
    expect(url.searchParams.get("expand")).toBe("current");
    expect(url.searchParams.get("limit")).toBe("10");
    expect(url.searchParams.get("cursor")).toBe("abc=");
    expect(answer).toMatchObject({
      items: [{ id: "b_1", limit: 1000, actualSpend: 412.25 }],
      nextCursor: null,
      skipped: 1,
    });
  });

  it("carries the test key and says so", async () => {
    const stub = serve(JSON.stringify(budgets(BUDGET)));
    const answer = await call("cloudzero_budget_list", {}, "t1");
    expect(stub.only.headers["cloudzero-test-key"]).toBe("t1");
    expect(answer).toMatchObject({ testMode: true });
  });
});

describe("cloudzero_budget_get", () => {
  it("reads one budget with its current spend", async () => {
    const stub = serve(JSON.stringify({ budget: BUDGET }));
    const answer = await call("cloudzero_budget_get", { budgetId: "b_1" });
    expect(stub.only.url).toBe(`${BASE}/v2/budgets/b_1?expand=current`);
    expect(answer).toMatchObject({ id: "b_1", viewId: "v_1" });
  });

  it("names the budget on a 404", async () => {
    serve(notFound());
    await expect(call("cloudzero_budget_get", { budgetId: "b_9" })).rejects.toThrow(
      "no CloudZero budget b_9",
    );
  });
});

describe("cloudzero_insight_list", () => {
  it("filters by status and effort, each value repeated", async () => {
    const stub = serve(JSON.stringify(insights(INSIGHT)));
    const answer = await call("cloudzero_insight_list", {
      status: ["new", "in_progress"],
      effort: ["low"],
    });
    const url = new URL(stub.only.url);
    expect(url.pathname).toBe("/v2/insights");
    expect(url.searchParams.getAll("status")).toEqual(["new", "in_progress"]);
    expect(url.searchParams.getAll("effort")).toEqual(["low"]);
    expect(url.searchParams.get("limit")).toBe("100");
    expect(answer).toMatchObject({ items: [{ id: "i_1", costImpact: 120.5 }], skipped: 0 });
  });

  it("refuses a status CloudZero does not have for insights", async () => {
    serve(JSON.stringify(insights(INSIGHT)));
    await expect(call("cloudzero_insight_list", { status: ["not_started"] })).rejects.toThrow(
      /"status"/,
    );
    expect(http?.calls).toHaveLength(0);
  });

  it("carries the test key and says so", async () => {
    const stub = serve(JSON.stringify(insights(INSIGHT)));
    expect(await call("cloudzero_insight_list", {}, "t1")).toMatchObject({ testMode: true });
    expect(stub.only.headers["cloudzero-test-key"]).toBe("t1");
  });
});

describe("cloudzero_insight_get", () => {
  it("reads one insight", async () => {
    const stub = serve(JSON.stringify({ insight: INSIGHT }));
    expect(await call("cloudzero_insight_get", { insightId: "i_1" })).toMatchObject({
      id: "i_1",
    });
    expect(stub.only.url).toBe(`${BASE}/v2/insights/i_1`);
  });

  it("names the insight on a 404", async () => {
    serve(notFound());
    await expect(call("cloudzero_insight_get", { insightId: "i_9" })).rejects.toThrow(
      "no CloudZero insight i_9",
    );
  });
});

describe("cloudzero_recommendation_list", () => {
  it("always sends a limit, since CloudZero's own default is 60000", async () => {
    const stub = serve(JSON.stringify(recommendations(RECOMMENDATION)));
    await call("cloudzero_recommendation_list", {});
    const url = new URL(stub.only.url);
    expect(url.pathname).toBe("/v2/optimize/recommendations");
    expect(url.searchParams.get("limit")).toBe("100");
    expect(url.searchParams.has("offset")).toBe(false);
  });

  it("filters by status, pages by cursor, and maps each recommendation", async () => {
    const stub = serve(
      JSON.stringify({
        recommendations: [RECOMMENDATION, { title: "no id" }],
        pagination: pagination("n+1"),
      }),
    );
    const answer = await call("cloudzero_recommendation_list", {
      status: ["not_started", "in_progress"],
      limit: 1000,
      cursor: "c=",
    });
    const url = new URL(stub.only.url);
    expect(url.searchParams.getAll("status")).toEqual(["not_started", "in_progress"]);
    expect(url.searchParams.get("limit")).toBe("1000");
    expect(url.searchParams.get("cursor")).toBe("c=");
    expect(answer).toMatchObject({
      items: [{ id: "rec-12345" }],
      nextCursor: "n+1",
      skipped: 1,
    });
  });

  it("refuses a limit over 1000", async () => {
    serve(JSON.stringify(recommendations()));
    await expect(call("cloudzero_recommendation_list", { limit: 1001 })).rejects.toThrow(/"limit"/);
  });

  it("never sends the test key: Optimize documents no test mode", async () => {
    const stub = serve(JSON.stringify(recommendations(RECOMMENDATION)));
    const answer = await call("cloudzero_recommendation_list", {}, "t1");
    expect(stub.only.headers["cloudzero-test-key"]).toBeUndefined();
    expect(answer).not.toHaveProperty("testMode");
  });
});

describe("cloudzero_recommendation_get", () => {
  it("reads one recommendation, without the test key", async () => {
    const stub = serve(JSON.stringify({ recommendation: RECOMMENDATION, columns: [] }));
    const answer = await call(
      "cloudzero_recommendation_get",
      { recommendationId: "rec-12345" },
      "t1",
    );
    expect(stub.only.url).toBe(`${BASE}/v2/optimize/recommendations/rec-12345`);
    expect(stub.only.headers["cloudzero-test-key"]).toBeUndefined();
    expect(answer).toMatchObject({ id: "rec-12345", effort: "low" });
  });

  it("refuses a reply that holds a recommendation with no id", async () => {
    serve(JSON.stringify({ recommendation: { title: "no id" } }));
    await expect(
      call("cloudzero_recommendation_get", { recommendationId: "rec-9" }),
    ).rejects.toThrow("CloudZero's recommendation rec-9 has no id");
  });

  it("names the recommendation on a 404 or a 422", async () => {
    for (const status of [404, 422]) {
      serve({ status, body: JSON.stringify({ detail: [{ msg: "x" }] }) });
      await expect(
        call("cloudzero_recommendation_get", { recommendationId: "rec-9" }),
      ).rejects.toThrow("no CloudZero recommendation rec-9");
      http?.restore();
    }
  });
});
