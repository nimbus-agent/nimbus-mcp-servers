import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { FetchStub } from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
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

const ANOMALY = {
  id: ANOMALY_ID,
  accountId: "crn:1:aws-account/123456",
  accountName: "Production",
  cloud: "aws",
  startDate: "2021-11-01T00:00:00Z",
  endDate: null,
  status: "active",
  cost: 400,
  costImpact: 371.82,
  costImpactPercentage: 86.14,
  durationDays: null,
  dimensions: RAW_ANOMALY.dimensions,
  feedback: [{ feedback: "YES", createdAt: "2021-12-20T15:08:59Z" }],
};

let http: FetchStub | undefined;

function call(tool: string, args: Record<string, unknown>, data: unknown): Promise<unknown> {
  http?.restore();
  http = stubGraphql(() => data);
  return configured(() => toolsAt().callJson(tool, args));
}

const sent = () => graphqlOf(http === undefined ? undefined : calls(http)[0]);

beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
});

afterEach(() => {
  resetConnectorModeForTests();
  http?.restore();
  http = undefined;
});

describe("cloudhealth_cost_anomaly_list", () => {
  const edges = (...nodes: unknown[]) => ({
    costAnomalies: { edges: nodes.map((node) => ({ node })) },
  });

  it("lists the last 90 days, newest first, without the people who gave feedback", async () => {
    const answer = await call("cloudhealth_cost_anomaly_list", {}, edges(RAW_ANOMALY, {}));
    expect(answer).toEqual({ items: [ANOMALY], skipped: 1, mayHaveMore: false });
    expect(JSON.stringify(answer)).not.toContain(USER);
    expect(sent().query).toContain(
      'costAnomalies(first: 50, filterRules: [{field: "timePeriod", filterType: GT, filterValues: ["LAST_90"]}], sortRules: [{field: "startDate", direction: DESC}])',
    );
    expect(sent().query).not.toContain("createdBy");
  });

  it("filters by cloud and status, and says when the limit cut the list", async () => {
    const args = { cloud: "azure", status: "inactive", limit: 1 };
    expect(
      await call("cloudhealth_cost_anomaly_list", args, edges({ ...RAW_ANOMALY, duration: 3 })),
    ).toMatchObject({ mayHaveMore: true, items: [{ durationDays: 3 }] });
    expect(sent().query).toContain('{field: "cloud", filterType: EQ, filterValues: ["azure"]}');
    expect(sent().query).toContain('{field: "status", filterType: EQ, filterValues: ["inactive"]}');
    expect(sent().query).toContain("first: 1,");
  });

  it("does not read a reply without a list as no anomalies", async () => {
    await expect(
      call("cloudhealth_cost_anomaly_list", {}, { costAnomalies: null }),
    ).rejects.toThrow("no list of costAnomalies");
  });
});

describe("cloudhealth_cost_anomaly_get", () => {
  const get = (node: unknown, anomalyId = ANOMALY_ID) =>
    call("cloudhealth_cost_anomaly_get", { anomalyId }, { node });

  it("reads one, sending its id as a variable", async () => {
    expect(await get(RAW_ANOMALY)).toEqual(ANOMALY);
    expect(sent().variables).toEqual({ id: ANOMALY_ID });
    expect(sent().query).not.toContain("createdBy");
  });

  it.each<[string, unknown]>([
    ["nothing", null],
    ["another kind of object", { __typename: "Budget", id: ANOMALY_ID }],
    ["another anomaly", { ...RAW_ANOMALY, id: "crn:1:cost-anomaly/x" }],
  ])("refuses %s", async (_name, node) => {
    await expect(get(node)).rejects.toThrow("no CloudHealth cost anomaly crn:1:cost-anomaly/");
  });

  it.each(["crn:1:budget/x", "crn:x:cost-anomaly/y", "crn:1:cost-anomaly/a\nb", "x"])(
    "refuses the id %p before any request",
    async (id) => {
      await expect(get(null, id)).rejects.toThrow("CRN");
      expect(http?.calls).toHaveLength(0);
    },
  );
});
