import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  approvedStandaloneWrite,
  type FetchStub,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { registerCloudhealthTools } from "../src/tools.ts";
import {
  ANOMALY_ID,
  calls,
  configured,
  graphqlOf,
  RAW_ANOMALY,
  stubGraphql,
  toolsAt,
  USER,
} from "./fixtures.ts";

const TOOL = "cloudhealth_cost_anomaly_feedback_update";
const SCOPE_ENV = "NIMBUS_MCP_CLOUDHEALTH_WRITE_SCOPE";
const ARGS = { anomalyId: ANOMALY_ID, feedback: "NO" };
const saved = { feedback: "NO", createdAt: "2026-12-22T10:00:00Z", createdBy: USER };

let http: FetchStub | undefined;

function serve(node: unknown = RAW_ANOMALY, feedback: unknown = [saved]): FetchStub {
  http?.restore();
  http = stubGraphql(({ query }) =>
    query.includes("saveAnomalyFeedback")
      ? { saveAnomalyFeedback: { costAnomalyFeedback: feedback } }
      : { node },
  );
  return http;
}

const send = (args: Record<string, unknown> = ARGS) =>
  configured(() => toolsAt().callJson(TOOL, args));

const standalone = (scope: string) =>
  configured(() =>
    approvedStandaloneWrite(
      (server: never) => registerCloudhealthTools(server),
      { [SCOPE_ENV]: scope },
      TOOL,
      ARGS,
    ),
  );

beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
});

afterEach(() => {
  resetConnectorModeForTests();
  http?.restore();
  http = undefined;
});

describe(TOOL, () => {
  it("answers one anomaly, after reading it", async () => {
    const stub = serve();
    expect(await send()).toEqual({
      ok: true,
      anomalyId: ANOMALY_ID,
      feedback: "NO",
      createdAt: "2026-12-22T10:00:00Z",
    });
    const documents = calls(stub).map((c) => graphqlOf(c).query);
    expect(documents).toHaveLength(2);
    expect(documents[0]).toContain("node(id: $id)");
    expect(documents[1]).toBe(
      `mutation { saveAnomalyFeedback(input: {anomalyIds: [${JSON.stringify(ANOMALY_ID)}], feedback: NO}) { costAnomalyFeedback { feedback createdAt } } }`,
    );
  });

  it("sends nothing for an unknown anomaly, or another kind of object", async () => {
    for (const node of [null, { ...RAW_ANOMALY, __typename: "Budget" }]) {
      const stub = serve(node);
      await expect(send()).rejects.toThrow("no CloudHealth cost anomaly");
      expect(calls(stub)).toHaveLength(1);
    }
  });

  it.each<[string, unknown]>([
    ["nothing", null],
    ["no entry", []],
    ["another answer", [{ ...saved, feedback: "YES" }]],
    ["two entries", [saved, saved]],
  ])("does not report %s as saved", async (_name, feedback) => {
    serve(RAW_ANOMALY, feedback);
    await expect(send()).rejects.toThrow("did not confirm the feedback");
  });

  it("is scoped by the tenant in the anomaly's id, and records the earlier answer only", async () => {
    resetConnectorModeForTests();
    setConnectorMode("standalone");
    const stub = serve();
    expect((await standalone("tenant:2")).answer).toEqual({
      ok: false,
      error: `out of scope: tenant:1 is not in ${SCOPE_ENV}`,
    });
    expect(stub.calls).toHaveLength(0);
    const run = await standalone("tenant:1");
    expect(run.answer).toMatchObject({ ok: true });
    expect(JSON.stringify(run)).toContain("2021-12-20T15:08:59Z");
    expect(JSON.stringify(run)).not.toContain(USER);
  });
});
