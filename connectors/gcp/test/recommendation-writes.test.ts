import { describe, expect, test } from "bun:test";
import { approvedStandaloneWrite, withEnv } from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { registerGcpTools } from "../src/tools.ts";
import { DOC_REC, REC_NAME } from "./gcp-fixtures.ts";
import { apiCalls, google, keyEnv, RECOMMENDER, text, useGcpTools } from "./gcp-harness.ts";

const { tools } = useGcpTools(() => setConnectorMode("gateway"));

const call = (tool: string, args: Record<string, unknown>) => text(() => tools().call(tool, args));
const inState = (state: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ ...DOC_REC, stateInfo: { state }, ...extra });

const MARKS = [
  ["gcp_recommendation_mark_claimed", "markClaimed", "CLAIMED"],
  ["gcp_recommendation_mark_succeeded", "markSucceeded", "SUCCEEDED"],
  ["gcp_recommendation_mark_failed", "markFailed", "FAILED"],
  ["gcp_recommendation_mark_dismissed", "markDismissed", "DISMISSED"],
] as const;

describe("the recommendation marks", () => {
  test("each reads, then POSTs its mark with the etag read", async () => {
    for (const [tool, verb, state] of MARKS) {
      const http = google((req) => (req.method === "GET" ? inState("ACTIVE") : inState(state)));
      const args: Record<string, unknown> = { recommendation: REC_NAME };
      if (verb !== "markDismissed") args["stateMetadata"] = { ticket: "OPS-12" };
      expect(JSON.parse(await call(tool, args))).toEqual({
        ok: true,
        recommendation: REC_NAME,
        state,
      });
      const [get, post] = apiCalls(http);
      expect(get?.url).toBe(`${RECOMMENDER}/${REC_NAME}`);
      expect(post?.method).toBe("POST");
      expect(post?.url).toBe(`${RECOMMENDER}/${REC_NAME}:${verb}`);
      expect(JSON.parse(post?.body ?? "{}")).toEqual(
        verb === "markDismissed"
          ? { etag: '"rec-etag-1"' }
          : { etag: '"rec-etag-1"', stateMetadata: { ticket: "OPS-12" } },
      );
    }
  });

  test("Review Focus 5: a state the mark cannot leave is refused, naming it, before the POST", async () => {
    const refused: Array<[string, string]> = [
      ["gcp_recommendation_mark_dismissed", "CLAIMED"],
      ["gcp_recommendation_mark_dismissed", "DISMISSED"],
      ["gcp_recommendation_mark_claimed", "DISMISSED"],
      ["gcp_recommendation_mark_succeeded", "DISMISSED"],
      ["gcp_recommendation_mark_failed", "DISMISSED"],
    ];
    for (const [tool, state] of refused) {
      const http = google((req) => (req.method === "GET" ? inState(state) : undefined));
      const msg = await call(tool, { recommendation: REC_NAME });
      expect(msg).toContain(state);
      expect(apiCalls(http).map((c) => c.method)).toEqual(["GET"]);
    }
    for (const from of ["CLAIMED", "SUCCEEDED", "FAILED"]) {
      google((req) => (req.method === "GET" ? inState(from) : inState("FAILED")));
      expect(
        JSON.parse(await call("gcp_recommendation_mark_failed", { recommendation: REC_NAME })),
      ).toMatchObject({
        ok: true,
      });
    }
  });

  test("Review Focus 5: no etag, or a 409 or 412, is refused plainly", async () => {
    let http = google((req) =>
      req.method === "GET" ? inState("ACTIVE", { etag: undefined }) : undefined,
    );
    expect(await call("gcp_recommendation_mark_claimed", { recommendation: REC_NAME })).toContain(
      "etag",
    );
    expect(apiCalls(http)).toHaveLength(1);
    for (const status of [409, 412]) {
      http = google((req) =>
        req.method === "GET"
          ? inState("ACTIVE")
          : { status, body: '{"error":{"status":"FAILED_PRECONDITION"}}' },
      );
      expect(
        await call("gcp_recommendation_mark_dismissed", { recommendation: REC_NAME }),
      ).toContain("the recommendation changed since it was read");
    }
  });

  test("a bad stateMetadata key or value, or a non-cost recommendation, is refused at the schema", async () => {
    const http = google(() => undefined);
    for (const args of [
      { recommendation: REC_NAME, stateMetadata: { Bad: "x" } },
      { recommendation: REC_NAME, stateMetadata: { ok: "a b" } },
      {
        recommendation:
          "projects/my-project/locations/global/recommenders/google.iam.policy.Recommender/recommendations/r1",
      },
    ]) {
      expect(await call("gcp_recommendation_mark_claimed", args)).toMatch(
        /not a state metadata|not a cost recommendation/,
      );
    }
    expect(apiCalls(http)).toHaveLength(0);
  });
});

describe("the marks standalone", () => {
  const standalone = (scope: string, tool: string, args: Record<string, unknown>) => {
    resetConnectorModeForTests();
    setConnectorMode("standalone");
    return withEnv(keyEnv(), () =>
      approvedStandaloneWrite(registerGcpTools, { NIMBUS_MCP_GCP_WRITE_SCOPE: scope }, tool, args),
    );
  };

  test("are scoped by recommendation name", async () => {
    let http = google(() => inState("ACTIVE"));
    const out = await standalone(
      "recommendation:projects/my-project/locations/global/recommenders/x/recommendations/other",
      "gcp_recommendation_mark_dismissed",
      { recommendation: REC_NAME },
    );
    expect(out.answer).toMatchObject({ ok: false, error: expect.stringContaining("out of scope") });
    expect(apiCalls(http)).toHaveLength(0);
    http = google((req) => (req.method === "GET" ? inState("ACTIVE") : inState("DISMISSED")));
    const ok = await standalone(`recommendation:${REC_NAME}`, "gcp_recommendation_mark_dismissed", {
      recommendation: REC_NAME,
    });
    expect(ok.answer).toEqual({ ok: true, recommendation: REC_NAME, state: "DISMISSED" });
  });
});

describe("final review fixes", () => {
  test("I2: a 400 FAILED_PRECONDITION on a mark reads as changed since it was read", async () => {
    google((req) =>
      req.method === "GET"
        ? inState("ACTIVE")
        : {
            status: 400,
            body: '{"error":{"code":400,"status":"FAILED_PRECONDITION","message":"etag mismatch"}}',
          },
    );
    expect(await call("gcp_recommendation_mark_claimed", { recommendation: REC_NAME })).toContain(
      "the recommendation changed since it was read",
    );
  });
});
