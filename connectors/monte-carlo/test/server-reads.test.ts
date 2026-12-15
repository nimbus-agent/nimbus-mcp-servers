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
import { registerMonteCarloTools } from "../src/server.ts";

const GRAPHQL = "https://api.getmontecarlo.com/graphql";

/**
 * Two `Alert` nodes shaped as the documented example (https://apidocs.getmontecarlo.com/,
 * `definition-Alert`): `id` is a UUID, `createdTime` an ISO date-time, `tables` a list of
 * `TableOutput { tableId }`.
 */
const ALERTS = [
  {
    id: "0d83e150-a94c-4876-8d3e-75b37fd9f5b0",
    title: "Freshness anomaly on orders",
    status: "ACKNOWLEDGED",
    severity: "SEV_1",
    createdTime: "2007-12-03T10:15:30Z",
    url: "https://getmontecarlo.com/alerts/0d83e150-a94c-4876-8d3e-75b37fd9f5b0",
    tables: [{ tableId: "analytics:prod.orders" }, { tableId: "analytics:prod.order_items" }],
  },
  {
    id: "f83867b6-8f25-428b-807c-08518f63384c",
    title: "Volume anomaly on users",
    status: null,
    severity: null,
    createdTime: "2026-11-30T08:00:00Z",
    url: null,
    tables: [{ tableId: null }],
  },
];

/** What the connector emits for ALERTS: the output contract the gateway's mapper reads. */
const MAPPED = [
  {
    incidentId: "0d83e150-a94c-4876-8d3e-75b37fd9f5b0",
    title: "Freshness anomaly on orders",
    status: "ACKNOWLEDGED",
    severity: "SEV_1",
    firstSeenAt: "2007-12-03T10:15:30Z",
    monitoredTable: "analytics:prod.orders",
    url: "https://getmontecarlo.com/alerts/0d83e150-a94c-4876-8d3e-75b37fd9f5b0",
  },
  {
    incidentId: "f83867b6-8f25-428b-807c-08518f63384c",
    title: "Volume anomaly on users",
    status: null,
    severity: null,
    firstSeenAt: "2026-11-30T08:00:00Z",
    monitoredTable: null,
    url: null,
  },
];

/** A `getAlerts` answer holding `nodes`, with an edge that carries no node and a node with no id. */
function alertsAnswer(nodes: readonly unknown[]): string {
  return JSON.stringify({
    data: {
      getAlerts: {
        edges: [
          ...nodes.map((node) => ({ node })),
          { cursor: "orphan-edge" },
          { node: { title: "no id" } },
        ],
        pageInfo: { hasNextPage: false, endCursor: null },
      },
    },
  });
}

let tools: CapturedTools;
let http: FetchStub | undefined;

function serve(reply: StubReply): FetchStub {
  http?.restore();
  http = stubFetch(reply);
  return http;
}

function configured(fn: () => Promise<void>): Promise<void> {
  return withEnv({ MONTECARLO_API_ID: "mc-id", MONTECARLO_API_TOKEN: "mc-token" }, fn);
}

// The read surface in gateway mode; list paging and the writes have their own test files.
beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
  tools = captureTools(registerMonteCarloTools);
});

afterEach(() => {
  http?.restore();
  http = undefined;
  resetConnectorModeForTests();
});

describe("monte-carlo read tools", () => {
  it("list maps each Alert onto the incident shape the gateway reads", async () => {
    serve(alertsAnswer(ALERTS));
    await configured(async () => {
      expect(await tools.callJson("montecarlo_list", {})).toEqual({
        items: MAPPED,
        nextCursor: null,
      });
    });
  });

  it("get asks getAlerts for that one id and returns it mapped", async () => {
    const stub = serve(alertsAnswer([ALERTS[1]]));
    const id = "f83867b6-8f25-428b-807c-08518f63384c";
    await configured(async () => {
      expect(await tools.callJson("montecarlo_get", { id })).toEqual(MAPPED[1]);
    });
    expect(`${stub.only.method} ${stub.only.url}`).toBe(`POST ${GRAPHQL}`);
    expect(stub.only.headers["x-mcd-id"]).toBe("mc-id");
    expect(stub.only.headers["x-mcd-token"]).toBe("mc-token");
    const body = JSON.parse(stub.only.body ?? "null") as { query: string; variables: unknown };
    expect(body.query).toContain("getAlerts(");
    // `ids` is the documented alternative to a time range.
    expect(body.variables).toEqual({ first: 1, after: null, ids: [id] });
  });

  it("get names an alert the API does not return", async () => {
    serve(alertsAnswer([]));
    const id = "0d83e150-a94c-4876-8d3e-75b37fd9f5b1";
    await configured(async () => {
      await expect(tools.call("montecarlo_get", { id })).rejects.toThrow(
        `Monte Carlo incident not found: ${id}`,
      );
    });
  });

  it("get refuses an id that is not a UUID without asking the API", async () => {
    const stub = serve(alertsAnswer(ALERTS));
    await configured(async () => {
      await expect(tools.call("montecarlo_get", { id: "inc-9" })).rejects.toThrow(
        "Monte Carlo incident not found: inc-9",
      );
    });
    expect(stub.calls).toEqual([]);
  });

  it("search matches incident id, status, severity and table, skipping unusable edges", async () => {
    serve(alertsAnswer(ALERTS));
    const ids = async (query: string): Promise<unknown[]> => {
      let out: unknown;
      await configured(async () => {
        out = await tools.callJson("montecarlo_search", { query });
      });
      return (out as { matches: { incidentId: string }[] }).matches.map((m) => m.incidentId);
    };
    const first = MAPPED[0]?.incidentId;
    expect(await ids("0D83E150")).toEqual([first]);
    expect(await ids("acknowledged")).toEqual([first]);
    expect(await ids("sev_1")).toEqual([first]);
    expect(await ids("prod.orders")).toEqual([first]);
    expect(await ids("payments")).toEqual([]);
  });

  it("finds nothing in an answer that is not an object", async () => {
    serve('["unexpected"]');
    await configured(async () => {
      expect(await tools.callJson("montecarlo_search", { query: "inc" })).toEqual({
        matches: [],
      });
    });
  });

  it("reports a GraphQL error by its message, or verbatim when it has none", async () => {
    serve('{"errors":[{"message":"Unauthorized"}]}');
    await configured(async () => {
      await expect(tools.call("montecarlo_search", { query: "x" })).rejects.toThrow(
        "Monte Carlo GraphQL error: Unauthorized",
      );
    });
    serve('{"errors":[{"code":"RATE_LIMITED"}]}');
    await configured(async () => {
      await expect(tools.call("montecarlo_search", { query: "x" })).rejects.toThrow(
        'Monte Carlo GraphQL error: {"code":"RATE_LIMITED"}',
      );
    });
  });

  it("refuses without MONTECARLO_API_TOKEN, before any request, and quotes an HTTP failure", async () => {
    const id = "0d83e150-a94c-4876-8d3e-75b37fd9f5b0";
    const stub = serve("{}");
    await withEnv({ MONTECARLO_API_ID: "mc-id", MONTECARLO_API_TOKEN: undefined }, async () => {
      await expect(tools.call("montecarlo_get", { id })).rejects.toThrow(
        "MONTECARLO_API_TOKEN is not set",
      );
    });
    expect(stub.calls).toEqual([]);

    serve({ status: 503, body: "maintenance" });
    await configured(async () => {
      await expect(tools.call("montecarlo_get", { id })).rejects.toThrow(
        "Monte Carlo API error 503: maintenance",
      );
    });
  });
});
