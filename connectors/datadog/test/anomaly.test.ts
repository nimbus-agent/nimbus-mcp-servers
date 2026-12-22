import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  type FetchStub,
  type StubReply,
  stubFetch,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { datadogAnomaly } from "../src/anomaly.ts";
import { configured, NOW, paramsOf, toolsAt, USER_EMAIL } from "./fixtures.ts";

const ID = "b0a6aaa9-3c4c-48cb-9447-a0d1338b3e09";
const RAW = {
  uuid: ID,
  provider: "aws",
  actual_cost: 3001.24,
  anomalous_cost_change: 1250.75,
  max_cost: 5000.5,
  anomaly_start: 1730259950000,
  anomaly_end: 1730429150000,
  dimensions: { service: "ec2" },
  correlated_tags: { region: ["us-east-1", "us-west-2"] },
  query: "sum:aws.cost.net.amortized{*}.rollup(sum, daily)",
};
const DISMISSED = {
  ...RAW,
  dismissal: {
    dismissal_id: "d-1",
    cause: "false_positive",
    message: "Planned change.",
    updated_at: 1730344150000,
    updated_by: USER_EMAIL,
  },
};

let http: FetchStub | undefined;

function call(tool: string, args: Record<string, unknown>, reply: StubReply): Promise<unknown> {
  http?.restore();
  http = stubFetch(reply);
  return configured(() => toolsAt().callJson(tool, args));
}

function page(anomalies: unknown[], total: unknown): string {
  return JSON.stringify({
    data: { id: "anomalies", type: "anomalies", attributes: { anomalies, total_count: total } },
  });
}

const list = (args: Record<string, unknown>, anomalies: unknown[] = [RAW], total: unknown = 1) =>
  call("datadog_cost_anomaly_list", args, page(anomalies, total));

beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
});

afterEach(() => {
  resetConnectorModeForTests();
  http?.restore();
  http = undefined;
});

describe("datadogAnomaly", () => {
  it("maps the documented example", () => {
    expect(datadogAnomaly(RAW)).toEqual({
      id: ID,
      provider: "aws",
      start: "2024-10-30T03:45:50.000Z",
      end: "2024-11-01T02:45:50.000Z",
      actualCost: 3001.24,
      anomalousCostChange: 1250.75,
      maxCost: 5000.5,
      dimensions: { service: "ec2" },
      correlatedTags: { region: ["us-east-1", "us-west-2"] },
      query: RAW.query,
      dismissal: null,
    });
  });

  it("keeps why it was dismissed, never by whom", () => {
    const mapped = datadogAnomaly(DISMISSED);
    expect(mapped?.dismissal).toEqual({
      cause: "false_positive",
      message: "Planned change.",
      updatedAt: "2024-10-31T03:09:10.000Z",
    });
    expect(JSON.stringify(mapped)).not.toContain(USER_EMAIL);
  });

  it("reads what it cannot parse as null, and nothing without an id", () => {
    expect(
      datadogAnomaly({ uuid: ID, actual_cost: "9", anomaly_start: 1e300, correlated_tags: null }),
    ).toMatchObject({ actualCost: null, start: null, correlatedTags: {}, dimensions: {} });
    expect(datadogAnomaly({ ...RAW, uuid: undefined })).toBeNull();
  });
});

describe("datadog_cost_anomaly_list", () => {
  it("lists unresolved anomalies, 50 at a time, over Datadog's own window by default", async () => {
    const answer = await list({});
    expect(answer).toMatchObject({ items: [{ id: ID }], totalCount: 1, nextOffset: null });
    expect([...paramsOf(http?.only)]).toEqual([
      ["dismissal_cause", "none"],
      ["limit", "50"],
      ["offset", "0"],
    ]);
  });

  it("sends the window, the state and each provider", async () => {
    await list({
      sinceMs: NOW - 1000,
      untilMs: NOW,
      state: "resolved",
      providers: ["aws", "OpenAI"],
      limit: 5,
      offset: 10,
    });
    const params = paramsOf(http?.only);
    expect(params.get("start")).toBe(String(NOW - 1000));
    expect(params.get("end")).toBe(String(NOW));
    expect(params.get("dismissal_cause")).toBe("all");
    expect(params.getAll("provider_ids")).toEqual(["aws", "OpenAI"]);
    expect(params.get("limit")).toBe("5");
    expect(params.get("offset")).toBe("10");
  });

  it.each([
    [{ sinceMs: NOW }, "give both sinceMs and untilMs, or neither"],
    [{ untilMs: NOW }, "give both sinceMs and untilMs, or neither"],
    [{ sinceMs: NOW, untilMs: NOW }, "untilMs must be after sinceMs"],
  ])("refuses the window %j before asking", async (args, message) => {
    await expect(list(args)).rejects.toThrow(message);
    expect(http?.calls).toHaveLength(0);
  });

  it.each([
    ["more remain", { offset: 2 }, [RAW, RAW], 9, 4],
    ["the offset is past a million", { offset: 1_000_001 }, [RAW, RAW], 1_000_004, 1_000_003],
    ["the total is reached", { offset: 7 }, [RAW, RAW], 9, null],
    ["the page is empty", { offset: 4 }, [], 9, null],
    ["an unreadable total and a full page", { limit: 2 }, [RAW, RAW], "?", 2],
    ["an unreadable total and a short page", { limit: 3 }, [RAW, RAW], "?", null],
  ])("pages on when it should: %s", async (_name, args, anomalies, total, next) => {
    expect(await list(args, anomalies, total)).toMatchObject({ nextOffset: next });
  });

  it("counts an anomaly with no id, and still pages past it", async () => {
    expect(await list({}, [{}, RAW], 5)).toMatchObject({ skipped: 1, nextOffset: 2 });
  });
});

describe("datadog_cost_anomaly_get", () => {
  it("gets one, without who dismissed it", async () => {
    const answer = await call(
      "datadog_cost_anomaly_get",
      { anomalyId: ID },
      JSON.stringify({ data: { id: ID, type: "anomalies", attributes: DISMISSED } }),
    );
    expect(new URL(http?.only.url ?? "").pathname).toBe(`/api/v2/cost/anomalies/${ID}`);
    expect(answer).toMatchObject({ id: ID, dismissal: { cause: "false_positive" } });
    expect(JSON.stringify(answer)).not.toContain(USER_EMAIL);
  });

  it("names an unknown one", async () => {
    await expect(
      call("datadog_cost_anomaly_get", { anomalyId: "a-9" }, { status: 404, body: "{}" }),
    ).rejects.toThrow("no Datadog cost anomaly a-9");
  });
});
