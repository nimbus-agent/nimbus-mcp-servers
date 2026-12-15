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
import { registerBigeyeTools } from "../src/server.ts";

/**
 * Issues shaped as the documented `Issue` schema (docs.bigeye.com, IssueService_GetIssues):
 * `id` is an int32, `currentStatus` an `IssueStatus`, `openedTimeSeconds` an int64 string, and
 * the monitored table is in `metricMetadata { schemaName, datasetName }`.
 */
const ISSUES = [
  {
    id: 41,
    name: "Freshness: orders",
    summary: "orders table is 6h stale",
    description: "Hours since last load exceeded the threshold",
    currentStatus: "ISSUE_STATUS_NEW",
    priority: "ISSUE_PRIORITY_HIGH",
    openedTimeSeconds: "1765800000",
    metricMetadata: { schemaName: "ANALYTICS.PROD", datasetName: "ORDERS", warehouseName: "SF" },
  },
  {
    id: 42,
    name: "Null rate: customers.email",
    currentStatus: "ISSUE_STATUS_ACKNOWLEDGED",
    metricMetadata: { datasetName: "CUSTOMERS" },
  },
  { id: 43, name: "No metric metadata" },
  // Rows a misbehaving API could return: none has a usable id.
  { id: "not-an-int", name: "weird" },
  { name: "no id" },
  ["not", "a", "row"],
  null,
];

/** What the connector emits for the first three: the output contract the gateway's mapper reads. */
const MAPPED = [
  {
    issueId: "41",
    name: "Freshness: orders",
    summary: "orders table is 6h stale",
    description: "Hours since last load exceeded the threshold",
    status: "ISSUE_STATUS_NEW",
    priority: "ISSUE_PRIORITY_HIGH",
    openedTimeSeconds: "1765800000",
    monitoredTable: "ANALYTICS.PROD.ORDERS",
    slaStatus: null,
    anomaly: null,
  },
  {
    issueId: "42",
    name: "Null rate: customers.email",
    summary: null,
    description: null,
    status: "ISSUE_STATUS_ACKNOWLEDGED",
    priority: null,
    openedTimeSeconds: null,
    monitoredTable: "CUSTOMERS",
    slaStatus: null,
    anomaly: null,
  },
  {
    issueId: "43",
    name: "No metric metadata",
    summary: null,
    description: null,
    status: null,
    priority: null,
    openedTimeSeconds: null,
    monitoredTable: null,
    slaStatus: null,
    anomaly: null,
  },
];

let tools: CapturedTools;
let http: FetchStub | undefined;

function serve(reply: StubReply): FetchStub {
  http?.restore();
  http = stubFetch(reply);
  return http;
}

/** Run `fn` against a base URL that ends in a slash. */
function configured(fn: () => Promise<void>): Promise<void> {
  return withEnv({ BIGEYE_BASE_URL: "https://bigeye.example.com/", BIGEYE_API_KEY: "bk" }, fn);
}

beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
  tools = captureTools(registerBigeyeTools);
});

afterEach(() => {
  http?.restore();
  http = undefined;
  resetConnectorModeForTests();
});

describe("bigeye reads", () => {
  it("list maps each documented Issue onto the shape the gateway reads, dropping id-less rows", async () => {
    serve(JSON.stringify({ issue: ISSUES, paginationInfo: {} }));
    await configured(async () => {
      expect(await tools.callJson("bigeye_list", {})).toEqual({ items: MAPPED, nextCursor: null });
    });
  });

  it("get reads GET /api/v1/issues/{issueId} with apikey auth and returns the issue mapped", async () => {
    const stub = serve(JSON.stringify({ issue: [ISSUES[1]] }));
    await configured(async () => {
      expect(await tools.callJson("bigeye_get", { id: "42" })).toEqual(MAPPED[1]);
    });
    // One trailing slash is dropped from the base, never doubled into the path.
    expect(`${stub.only.method} ${stub.only.url}`).toBe(
      "GET https://bigeye.example.com/api/v1/issues/42",
    );
    expect(stub.only.headers["authorization"]).toBe("apikey bk");
  });

  it("get names an issue the API answers 404 or an empty list for", async () => {
    for (const reply of [{ status: 404, body: "not found" }, '{"issue":[]}', "null"]) {
      serve(reply);
      await configured(async () => {
        await expect(tools.call("bigeye_get", { id: "404" })).rejects.toThrow(
          "Bigeye issue not found: 404",
        );
      });
    }
  });

  it("get refuses an id that is not an int32 without asking the API", async () => {
    const stub = serve("{}");
    await configured(async () => {
      for (const id of ["is-1", "1/../2", "99999999999"]) {
        await expect(tools.call("bigeye_get", { id })).rejects.toThrow(
          `Bigeye issue not found: ${id}`,
        );
      }
    });
    expect(stub.calls).toEqual([]);
  });

  it("search asks POST /api/v1/issues/fetch for one page of 500 and matches name, summary, description", async () => {
    const stub = serve(JSON.stringify({ issue: ISSUES }));
    await configured(async () => {
      expect(await tools.callJson("bigeye_search", { query: "STALE" })).toEqual({
        matches: [MAPPED[0]],
      });
      expect(await tools.callJson("bigeye_search", { query: "customers.email" })).toEqual({
        matches: [MAPPED[1]],
      });
    });
    expect(stub.calls[0]?.url).toBe("https://bigeye.example.com/api/v1/issues/fetch");
    expect(JSON.parse(stub.calls[0]?.body ?? "null")).toEqual({ pageSize: 500 });
  });

  it("treats an answer with no issue list as no issues", async () => {
    for (const body of ['{"items":[]}', "null", '"text"', '{"issue":"x"}']) {
      serve(body);
      await configured(async () => {
        expect(await tools.callJson("bigeye_search", { query: "orders" })).toEqual({ matches: [] });
      });
    }
  });

  it("surfaces a failed read with its status and body", async () => {
    serve({ status: 502, body: "Bad Gateway" });
    await configured(async () => {
      await expect(tools.call("bigeye_search", { query: "x" })).rejects.toThrow(
        "Bigeye 502: Bad Gateway",
      );
      await expect(tools.call("bigeye_get", { id: "1" })).rejects.toThrow(
        "Bigeye 502: Bad Gateway",
      );
    });
  });
});
