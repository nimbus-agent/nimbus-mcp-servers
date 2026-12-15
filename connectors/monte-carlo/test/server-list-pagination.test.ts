import { afterEach, beforeEach, describe, expect, it, setSystemTime } from "bun:test";
import {
  type CapturedTools,
  captureTools,
  type FetchStub,
  type RecordedRequest,
  stubFetch,
  withEnv,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { registerMonteCarloTools } from "../src/server.ts";

// These cases assert the TOOL SURFACE, not the consent gate. Gateway mode is the shape they were
// written against: the connector registers everything and executor.ts (I2) is the gate. Reset on
// BOTH sides — bun test runs many files in ONE process.
let tools: CapturedTools;
let http: FetchStub | undefined;

const NOW = new Date("2026-12-15T12:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;

beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
  tools = captureTools(registerMonteCarloTools);
  setSystemTime(NOW);
});
afterEach(() => {
  http?.restore();
  http = undefined;
  setSystemTime();
  resetConnectorModeForTests();
});

interface GraphqlBody {
  readonly query: string;
  readonly variables: Record<string, unknown>;
}

function bodyOf(req: RecordedRequest | undefined): GraphqlBody {
  return JSON.parse(req?.body ?? "null") as GraphqlBody;
}

/** A UUID per short fixture name: alert ids are UUIDs (`Alert.id: UUID!`). */
function uuidFor(name: string): string {
  const hex = Buffer.from(name).toString("hex").padStart(12, "0").slice(-12);
  return `00000000-0000-4000-8000-${hex}`;
}

/** A `getAlerts` page holding alerts with these ids (short names become UUIDs). */
function alertsPage(
  ids: readonly string[],
  pageInfo: { hasNextPage: boolean; endCursor: string | null },
  rawIds = false,
): string {
  return JSON.stringify({
    data: {
      getAlerts: {
        edges: ids.map((id) => ({ cursor: id, node: { id: rawIds ? id : uuidFor(id) } })),
        pageInfo,
      },
    },
  });
}

function configured(fn: () => Promise<void>): Promise<void> {
  return withEnv({ MONTECARLO_API_ID: "id", MONTECARLO_API_TOKEN: "token" }, fn);
}

async function list(args: unknown): Promise<{ items: unknown[]; nextCursor: string | null }> {
  let out: unknown;
  await configured(async () => {
    out = await tools.callJson("montecarlo_list", args);
  });
  return out as { items: unknown[]; nextCursor: string | null };
}

const WINDOW = {
  after: new Date(NOW.getTime() - 59 * DAY_MS).toISOString(),
  before: NOW.toISOString(),
};

describe("montecarlo_list asks getAlerts, the documented replacement for getIncidents", () => {
  it("queries getAlerts (never the deprecated getIncidents) for the fields the gateway maps", async () => {
    http = stubFetch(alertsPage(["a"], { hasNextPage: false, endCursor: null }));
    await list({ limit: 2, cursor: null });
    const { query } = bodyOf(http.only);
    expect(query).toContain("getAlerts(");
    expect(query).not.toContain("getIncidents");
    // The documented `Alert` fields: https://apidocs.getmontecarlo.com/#definition-Alert
    for (const field of ["id", "status", "severity", "createdTime", "title", "url"]) {
      expect(query).toMatch(new RegExp(`\\b${field}\\b`));
    }
    expect(query).toMatch(/tables\s*\{\s*tableId\s*\}/);
    // The old, undocumented selection is gone.
    for (const field of ["incidentId", "firstSeenAt", "monitoredTable"]) {
      expect(query).not.toContain(field);
    }
  });

  it("passes a 59-day updatedTime range, since getAlerts demands a range within 2 months", async () => {
    http = stubFetch(alertsPage(["a"], { hasNextPage: false, endCursor: null }));
    await list({ limit: 2, cursor: null });
    expect(bodyOf(http.only).variables).toEqual({ first: 2, after: null, updatedTime: WINDOW });
  });

  it("threads the relay cursor and keeps the first page's range on every later page", async () => {
    http = stubFetch(alertsPage(["a", "b"], { hasNextPage: true, endCursor: "c2" }));
    const first = await list({ limit: 2, cursor: null });
    expect(first.items).toHaveLength(2);
    expect(first.nextCursor).not.toBeNull();

    // Time moves on between pages; the range must not, or the relay cursor points into another set.
    setSystemTime(new Date(NOW.getTime() + 5 * 60 * 1000));
    http.restore();
    http = stubFetch(alertsPage(["c"], { hasNextPage: false, endCursor: "c3" }));
    const second = await list({ limit: 2, cursor: first.nextCursor });
    expect(second.nextCursor).toBeNull();
    expect(bodyOf(http.only).variables).toEqual({ first: 2, after: "c2", updatedTime: WINDOW });
  });

  it("returns nextCursor=null when hasNextPage is false, or when there is no endCursor", async () => {
    http = stubFetch(alertsPage(["a"], { hasNextPage: false, endCursor: "c3" }));
    expect((await list({ limit: 2 })).nextCursor).toBeNull();
    http.restore();
    http = stubFetch(alertsPage(["a"], { hasNextPage: true, endCursor: null }));
    expect((await list({ limit: 2 })).nextCursor).toBeNull();
  });

  it("reads a cursor without a range prefix as a bare relay cursor over a fresh range", async () => {
    http = stubFetch(alertsPage([], { hasNextPage: false, endCursor: null }));
    await list({ cursor: "YXJyYXljb25uZWN0aW9uOjE5OQ==" });
    expect(bodyOf(http.only).variables).toEqual({
      first: 200,
      after: "YXJyYXljb25uZWN0aW9uOjE5OQ==",
      updatedTime: WINDOW,
    });
  });
});

describe("montecarlo_list keeps only alerts whose id is a UUID", () => {
  it("drops a node whose id is not a UUID, since get and the writes refuse it", async () => {
    http = stubFetch(
      alertsPage(["not-a-uuid", uuidFor("a")], { hasNextPage: false, endCursor: null }, true),
    );
    const out = await list({ limit: 2, cursor: null });
    expect(out.items).toHaveLength(1);
    expect(out.items[0]).toMatchObject({ incidentId: uuidFor("a") });
  });
});
