import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  approvedStandaloneWrite,
  type CapturedTools,
  captureTools,
  type FetchStub,
  type RecordedRequest,
  type StubReply,
  stubFetch,
  withEnv,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { registerCloudzeroTools } from "../src/tools.ts";
import { API_KEY, BASE, INSIGHT, REASON_SECRET, RECOMMENDATION } from "./fixtures.ts";

const register = (server: never) => registerCloudzeroTools(server);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TEST_MODE_REFUSAL =
  "CloudZero documents no test mode for recommendations; unset CLOUDZERO_TEST_KEY to change a live recommendation";

let tools: CapturedTools;
let http: FetchStub | undefined;

function serve(reply: StubReply | ((req: RecordedRequest) => StubReply | undefined)): FetchStub {
  http?.restore();
  http = stubFetch(reply);
  return http;
}

/** `read` for a GET, `write` for anything else. */
function serveWith(read: StubReply, write: StubReply): FetchStub {
  return serve((req) => (req.method === "GET" ? read : write));
}

const INSIGHT_READ = JSON.stringify({ insight: INSIGHT });
const RECOMMENDATION_READ = JSON.stringify({ recommendation: RECOMMENDATION });

function confirmed(ids: string[] = ["rec-12345"]): string {
  return JSON.stringify({
    recommendation_ids: ids,
    updates: { status: "addressed" },
    reason: null,
    status: "not_started",
    updated_ts: 1766400000,
  });
}

function configured<T>(fn: () => Promise<T>, env: Record<string, string | undefined> = {}) {
  return withEnv({ CLOUDZERO_API_KEY: API_KEY, CLOUDZERO_TEST_KEY: undefined, ...env }, fn);
}

function writeOf(stub: FetchStub): RecordedRequest | undefined {
  return stub.calls.find((c) => c.method !== "GET");
}

beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
  tools = captureTools(register);
});

afterEach(() => {
  resetConnectorModeForTests();
  http?.restore();
  http = undefined;
});

describe("cloudzero_insight_update", () => {
  it("reads the insight, then patches its status alone", async () => {
    const stub = serveWith(
      INSIGHT_READ,
      JSON.stringify({ insight: { ...INSIGHT, status: "addressed" } }),
    );
    const answer = await configured(() =>
      tools.callJson("cloudzero_insight_update", { insightId: "i_1", status: "addressed" }),
    );
    expect(stub.calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      `GET ${BASE}/v2/insights/i_1`,
      `PATCH ${BASE}/v2/insights/i_1`,
    ]);
    expect(JSON.parse(writeOf(stub)?.body ?? "null")).toEqual({ status: "addressed" });
    expect(writeOf(stub)?.headers["cloudzero-idempotency-key"]).toMatch(UUID);
    expect(answer).toEqual({
      ok: true,
      insight: expect.objectContaining({ id: "i_1", status: "addressed" }),
    });
  });

  it("refuses an unknown insight after the read alone", async () => {
    const stub = serveWith({ status: 404, body: "{}" }, "{}");
    await expect(
      configured(() =>
        tools.call("cloudzero_insight_update", { insightId: "i_9", status: "ignored" }),
      ),
    ).rejects.toThrow("no CloudZero insight i_9");
    expect(stub.calls.map((c) => c.method)).toEqual(["GET"]);
  });

  it("refuses a recommendation status, which insights do not have", async () => {
    serveWith(INSIGHT_READ, "{}");
    await expect(
      configured(() =>
        tools.call("cloudzero_insight_update", { insightId: "i_1", status: "not_started" }),
      ),
    ).rejects.toThrow(/"status"/);
    expect(http?.calls).toHaveLength(0);
  });

  it("carries the test key in test mode and says so", async () => {
    const stub = serveWith(INSIGHT_READ, INSIGHT_READ);
    const answer = await configured(
      () => tools.callJson("cloudzero_insight_update", { insightId: "i_1", status: "on_hold" }),
      { CLOUDZERO_TEST_KEY: "t1" },
    );
    expect(writeOf(stub)?.headers["cloudzero-test-key"]).toBe("t1");
    expect(answer).toMatchObject({ ok: true, testMode: true });
  });
});

describe("cloudzero_recommendation_update", () => {
  it("reads the recommendation, then sends a one-id bulk update with the reason", async () => {
    const stub = serveWith(RECOMMENDATION_READ, confirmed());
    const answer = await configured(() =>
      tools.callJson("cloudzero_recommendation_update", {
        recommendationId: "rec-12345",
        status: "addressed",
        reason: "resized in change 42",
      }),
    );
    expect(stub.calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      `GET ${BASE}/v2/optimize/recommendations/rec-12345`,
      `PATCH ${BASE}/v2/optimize/recommendations`,
    ]);
    expect(JSON.parse(writeOf(stub)?.body ?? "null")).toEqual({
      recommendation_ids: ["rec-12345"],
      updates: { status: "addressed" },
      reason: "resized in change 42",
    });
    expect(answer).toEqual({ ok: true, recommendationId: "rec-12345", status: "addressed" });
  });

  it("sends no reason when none is given", async () => {
    const stub = serveWith(RECOMMENDATION_READ, confirmed());
    await configured(() =>
      tools.callJson("cloudzero_recommendation_update", {
        recommendationId: "rec-12345",
        status: "ignored",
      }),
    );
    expect(JSON.parse(writeOf(stub)?.body ?? "null")).toEqual({
      recommendation_ids: ["rec-12345"],
      updates: { status: "ignored" },
    });
  });

  it("says the change was sent when the reply does not name exactly this id", async () => {
    for (const ids of [[], ["rec-other"], ["rec-12345", "rec-other"]]) {
      serveWith(RECOMMENDATION_READ, confirmed(ids));
      await expect(
        configured(() =>
          tools.call("cloudzero_recommendation_update", {
            recommendationId: "rec-12345",
            status: "addressed",
          }),
        ),
      ).rejects.toThrow(
        "CloudZero's reply did not confirm recommendation rec-12345; the change was sent, read it back before retrying",
      );
    }
  });

  it("refuses in test mode before any request", async () => {
    const stub = serveWith(RECOMMENDATION_READ, confirmed());
    await expect(
      configured(
        () =>
          tools.call("cloudzero_recommendation_update", {
            recommendationId: "rec-12345",
            status: "addressed",
          }),
        { CLOUDZERO_TEST_KEY: "t1" },
      ),
    ).rejects.toThrow(TEST_MODE_REFUSAL);
    expect(stub.calls).toHaveLength(0);
  });

  it("refuses a reason with a control character or over 256 characters", async () => {
    serveWith(RECOMMENDATION_READ, confirmed());
    for (const reason of ["a\nb", "r".repeat(257)]) {
      await expect(
        configured(() =>
          tools.call("cloudzero_recommendation_update", {
            recommendationId: "rec-12345",
            status: "addressed",
            reason,
          }),
        ),
      ).rejects.toThrow(/"reason"/);
    }
    expect(http?.calls).toHaveLength(0);
  });

  it("surfaces CloudZero's 422 message", async () => {
    serveWith(RECOMMENDATION_READ, {
      status: 422,
      body: JSON.stringify({ detail: [{ loc: ["body"], msg: "bad status", type: "x" }] }),
    });
    await expect(
      configured(() =>
        tools.call("cloudzero_recommendation_update", {
          recommendationId: "rec-12345",
          status: "addressed",
        }),
      ),
    ).rejects.toThrow("bad status");
  });

  it("names the recommendation when the read finds none", async () => {
    const stub = serveWith({ status: 422, body: "{}" }, confirmed());
    await expect(
      configured(() =>
        tools.call("cloudzero_recommendation_update", {
          recommendationId: "rec-9",
          status: "addressed",
        }),
      ),
    ).rejects.toThrow("no CloudZero recommendation rec-9");
    expect(stub.calls.map((c) => c.method)).toEqual(["GET"]);
  });
});

describe("standalone", () => {
  beforeEach(() => {
    resetConnectorModeForTests();
    setConnectorMode("standalone");
  });

  it("changes an insight inside insight: scope, recording it before", async () => {
    serveWith(INSIGHT_READ, INSIGHT_READ);
    const run = await configured(() =>
      approvedStandaloneWrite(
        register,
        { NIMBUS_MCP_CLOUDZERO_WRITE_SCOPE: "insight:i_1" },
        "cloudzero_insight_update",
        { insightId: "i_1", status: "addressed" },
      ),
    );
    expect(run.answer).toMatchObject({ ok: true });
    const executed = run.audit.find((e) => e.outcome === "executed");
    expect(executed?.detail["preState"]).toMatchObject({ id: "i_1", status: "new" });
  });

  it("changes a recommendation inside recommendation: scope, recording it before", async () => {
    serveWith(RECOMMENDATION_READ, confirmed());
    const run = await configured(() =>
      approvedStandaloneWrite(
        register,
        { NIMBUS_MCP_CLOUDZERO_WRITE_SCOPE: "recommendation:rec-12345" },
        "cloudzero_recommendation_update",
        { recommendationId: "rec-12345", status: "addressed" },
      ),
    );
    expect(run.answer).toMatchObject({ ok: true });
    const executed = run.audit.find((e) => e.outcome === "executed");
    expect(executed?.detail["preState"]).toMatchObject({
      id: "rec-12345",
      status: "not_started",
    });
    expect(JSON.stringify(executed?.detail["preState"])).not.toContain(REASON_SECRET);
  });

  it("refuses a recommendation change in test mode before asking", async () => {
    const stub = serveWith(RECOMMENDATION_READ, confirmed());
    const run = await configured(
      () =>
        approvedStandaloneWrite(
          register,
          { NIMBUS_MCP_CLOUDZERO_WRITE_SCOPE: "recommendation:rec-12345" },
          "cloudzero_recommendation_update",
          { recommendationId: "rec-12345", status: "addressed" },
        ),
      { CLOUDZERO_TEST_KEY: "t1" },
    );
    expect(run.answer).toEqual({ ok: false, error: TEST_MODE_REFUSAL });
    expect(stub.calls).toHaveLength(0);
  });

  it("refuses an insight out of scope", async () => {
    serveWith(INSIGHT_READ, INSIGHT_READ);
    const out = await configured(() =>
      approvedStandaloneWrite(
        register,
        { NIMBUS_MCP_CLOUDZERO_WRITE_SCOPE: "insight:i_1" },
        "cloudzero_insight_update",
        { insightId: "i_2", status: "addressed" },
      ),
    );
    expect(out.answer).toEqual({
      ok: false,
      error: "out of scope: insight:i_2 is not in NIMBUS_MCP_CLOUDZERO_WRITE_SCOPE",
    });
  });
});
