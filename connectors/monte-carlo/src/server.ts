import { z } from "zod";
import { type ConsentServer, createWriteToolRegistrar } from "../../../shared/consent-kit.ts";
import { cursorListInputSchema } from "../../../shared/cursor-list-tool.ts";
import { requiredEnv } from "../../../shared/env-json-api.ts";
import { guardedFetch } from "../../../shared/guarded-fetch.ts";
import { searchToolInputSchema } from "../../../shared/mcp-search-tool.ts";
import { mcpJsonResult as jsonResult } from "../../../shared/mcp-tool-kit.ts";
import {
  runReadOnlyMcpConnector,
  type ZodToolRegistrar,
} from "../../../shared/run-read-only-mcp-connector.ts";
import { asRecord } from "../../../shared/search-filter.ts";
import { filterMonteCarloIncidents } from "./search-filter.ts";

const GRAPHQL_URL = "https://api.getmontecarlo.com/graphql";

/**
 * Relay-paginated alerts query. `getIncidents` is deprecated in Monte Carlo's published schema
 * ("Use getAlerts instead", https://apidocs.getmontecarlo.com/#query-getIncidents), and the fields
 * this connector once selected from it (`incidentId`, `firstSeenAt`, `monitoredTable`, `status`) do
 * not exist on `Incident`. Every field below is on the documented `Alert` type
 * (https://apidocs.getmontecarlo.com/#definition-Alert). `getAlerts` demands either `ids` or a time
 * range "within 2 months", so a list passes `updatedTime` and a get passes `ids`. Arguments are
 * GraphQL *variables*, never string interpolation.
 */
const GET_ALERTS_QUERY = `
  query NimbusGetAlerts(
    $first: Int
    $after: String
    $updatedTime: DateTimeRangeInput
    $ids: [UUID!]
  ) {
    getAlerts(first: $first, after: $after, updatedTime: $updatedTime, ids: $ids) {
      edges {
        node {
          id
          title
          status
          severity
          createdTime
          url
          tables {
            tableId
          }
        }
      }
      pageInfo {
        hasNextPage
        endCursor
      }
    }
  }
`.trim();

/**
 * Single POST helper for the Monte Carlo GraphQL endpoint. Sends `{ query, variables }` with the
 * `x-mcd-id`/`x-mcd-token` key-pair auth headers, throws on a non-ok HTTP status or a non-empty
 * GraphQL `errors` array, and returns the parsed top-level response object. Reused by every read
 * and write tool so auth + error handling stay in one place.
 */
async function mcGraphql(
  apiId: string,
  apiToken: string,
  query: string,
  variables: Record<string, unknown>,
  kind: "read" | "write" = "read",
): Promise<Record<string, unknown>> {
  // `x-mcd-id` and `x-mcd-token` are custom headers, which a runtime re-sends on a cross-origin
  // redirect: every redirect is refused, and worded by whether anything was being written.
  const res = await guardedFetch(
    "Monte Carlo",
    GRAPHQL_URL,
    {
      method: "POST",
      headers: {
        "x-mcd-id": apiId,
        "x-mcd-token": apiToken,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ query, variables }),
    },
    { read: kind === "read" },
  );
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Monte Carlo API error ${String(res.status)}: ${text.slice(0, 400)}`);
  }
  const parsed = asRecord(JSON.parse(text) as unknown) ?? {};
  const errors = parsed["errors"];
  if (Array.isArray(errors) && errors.length > 0) {
    const first = asRecord(errors[0])?.["message"];
    const message = typeof first === "string" ? first : JSON.stringify(errors[0]);
    throw new Error(`Monte Carlo GraphQL error: ${message}`);
  }
  return parsed;
}

/**
 * The range a list passes. `getAlerts` takes `updatedTime` "within 2 months"; 59 days is inside
 * two months whichever two they are, and holds every alert updated since then — a status change
 * included, which a `createdTime` range would miss.
 */
const LIST_WINDOW_MS = 59 * 24 * 60 * 60 * 1000;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function stringOrNull(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}

/** The first table of an alert that names one (`Alert.tables: [TableOutput]`, `tableId`). */
function firstTableId(tables: unknown): string | null {
  if (!Array.isArray(tables)) return null;
  for (const t of tables) {
    const id = asRecord(t)?.["tableId"];
    if (typeof id === "string" && id !== "") return id;
  }
  return null;
}

/**
 * One `Alert` node onto the incident shape the Nimbus gateway's mapper reads
 * (`monte-carlo-dq-mapping.ts`): `id` (a UUID, the id in the alert's page URL) is `incidentId`,
 * `createdTime` is `firstSeenAt`, the first table is `monitoredTable`. Null for a node whose id is
 * missing or not a UUID.
 */
function toIncident(node: unknown): Record<string, unknown> | null {
  const r = asRecord(node);
  const id = r?.["id"];
  // A non-UUID id is dropped: `montecarlo_get` and both writes refuse it, and the gateway
  // builds the alert's page URL from it.
  if (r === undefined || typeof id !== "string" || !UUID_RE.test(id)) return null;
  return {
    incidentId: id,
    title: stringOrNull(r["title"]),
    status: stringOrNull(r["status"]),
    severity: stringOrNull(r["severity"]),
    firstSeenAt: stringOrNull(r["createdTime"]),
    monitoredTable: firstTableId(r["tables"]),
    url: stringOrNull(r["url"]),
  };
}

interface AlertsPage {
  readonly incidents: Record<string, unknown>[];
  readonly hasNextPage: boolean;
  readonly endCursor: string | null;
}

function parseAlertsPage(parsed: unknown): AlertsPage {
  const getAlerts = asRecord(asRecord(asRecord(parsed)?.["data"])?.["getAlerts"]);
  const edges = Array.isArray(getAlerts?.["edges"]) ? (getAlerts["edges"] as unknown[]) : [];
  const incidents: Record<string, unknown>[] = [];
  for (const edge of edges) {
    const incident = toIncident(asRecord(edge)?.["node"]);
    if (incident !== null) incidents.push(incident);
  }
  const pageInfo = asRecord(getAlerts?.["pageInfo"]);
  const hasNextPage = pageInfo?.["hasNextPage"] === true;
  const endCursor = typeof pageInfo?.["endCursor"] === "string" ? pageInfo["endCursor"] : null;
  return { incidents, hasNextPage, endCursor };
}

async function fetchAlertsPage(
  apiId: string,
  apiToken: string,
  variables: Record<string, unknown>,
): Promise<AlertsPage> {
  return parseAlertsPage(await mcGraphql(apiId, apiToken, GET_ALERTS_QUERY, variables));
}

/**
 * The list cursor is `<range end, epoch ms>:<relay cursor>`. A relay cursor is only valid against
 * the range it was issued for, so every page after the first reuses the first page's range rather
 * than sliding it to "now". A cursor without that prefix is read as a bare relay cursor.
 */
function parseListCursor(cursor: string | null | undefined): {
  readonly endMs: number;
  readonly after: string | null;
} {
  if (cursor === undefined || cursor === null || cursor === "") {
    return { endMs: Date.now(), after: null };
  }
  const m = /^(\d{1,15}):(.+)$/s.exec(cursor);
  if (m?.[1] !== undefined && m[2] !== undefined) return { endMs: Number(m[1]), after: m[2] };
  return { endMs: Date.now(), after: cursor };
}

function updatedTimeRange(endMs: number): { after: string; before: string } {
  return {
    after: new Date(endMs - LIST_WINDOW_MS).toISOString(),
    before: new Date(endMs).toISOString(),
  };
}

/**
 * The documented status change: `updateAlert(uuid: UUID!, status: AlertStatusInput)` — "Only
 * supplied fields will be updated" (https://apidocs.getmontecarlo.com/#mutation-updateAlert). It
 * replaces the deprecated `setIncidentFeedback`, whose `feedback: String!` takes lower-case options
 * this connector never sent.
 */
const UPDATE_ALERT_STATUS_MUTATION = `
  mutation NimbusUpdateAlertStatus($uuid: UUID!, $status: AlertStatusInput) {
    updateAlert(uuid: $uuid, status: $status) {
      alert {
        id
        status
      }
    }
  }
`.trim();

/** The `AlertStatusInput` values the two write tools set. */
type AlertStatusInput = "ACKNOWLEDGED" | "FIXED";

/** Set one alert's status; throws on a non-UUID id (before any request) or a GraphQL/HTTP error. */
async function updateAlertStatus(
  apiId: string,
  apiToken: string,
  incidentId: string,
  status: AlertStatusInput,
): Promise<void> {
  if (!UUID_RE.test(incidentId)) {
    throw new Error(`Monte Carlo incident id must be an alert UUID: ${incidentId}`);
  }
  await mcGraphql(
    apiId,
    apiToken,
    UPDATE_ALERT_STATUS_MUTATION,
    { uuid: incidentId, status },
    "write",
  );
}

/** One page (up to 500) of the last 59 days' alerts, for `_search`, which does not paginate. */
async function fetchIncidents(apiId: string, apiToken: string): Promise<unknown[]> {
  const page = await fetchAlertsPage(apiId, apiToken, {
    first: 500,
    after: null,
    updatedTime: updatedTimeRange(Date.now()),
  });
  return page.incidents;
}

export function registerMonteCarloTools(reg: ZodToolRegistrar, server: unknown): void {
  // Despite the read-only helper's name, this connector exposes write tools. The consent
  // kit needs the real server, which the helper now passes through as its second argument.
  const registerWriteTool = createWriteToolRegistrar(server as ConsentServer, {
    connector: "monte-carlo",
    scopeEnv: "NIMBUS_MCP_MONTE_CARLO_WRITE_SCOPE",
    scopeKinds: ["incident"],
  });

  reg(
    "montecarlo_list",
    "List Monte Carlo data-quality incidents updated in the last 59 days (relay GraphQL `getAlerts`; `incidentId` is the alert's UUID). Paginated: `cursor` (opaque) + `limit` (default 200, max 500) → `{ items, nextCursor }`.",
    cursorListInputSchema(),
    async (p) => {
      const apiId = requiredEnv("MONTECARLO_API_ID");
      const apiToken = requiredEnv("MONTECARLO_API_TOKEN");
      const first = p.limit ?? 200;
      const { endMs, after } = parseListCursor(p.cursor);
      const page = await fetchAlertsPage(apiId, apiToken, {
        first,
        after,
        updatedTime: updatedTimeRange(endMs),
      });
      const nextCursor =
        page.hasNextPage && page.endCursor !== null ? `${String(endMs)}:${page.endCursor}` : null;
      return jsonResult({ items: page.incidents, nextCursor });
    },
  );

  reg(
    "montecarlo_get",
    "Fetch one Monte Carlo incident by its id (the alert UUID). Throws when the incident is not found.",
    z.object({
      id: z.string().min(1),
    }),
    async (p) => {
      const apiId = requiredEnv("MONTECARLO_API_ID");
      const apiToken = requiredEnv("MONTECARLO_API_TOKEN");
      // `getAlerts(ids: [UUID!])` — anything that is not a UUID cannot name an alert.
      const page = UUID_RE.test(p.id)
        ? await fetchAlertsPage(apiId, apiToken, { first: 1, after: null, ids: [p.id] })
        : undefined;
      const found = page?.incidents.find(
        (inc) => String(inc["incidentId"]).toLowerCase() === p.id.toLowerCase(),
      );
      if (found === undefined) {
        throw new Error(`Monte Carlo incident not found: ${p.id}`);
      }
      return jsonResult(found);
    },
  );

  reg(
    "montecarlo_search",
    "Substring search across Monte Carlo incidents updated in the last 59 days (first 500). Matches the query (case-insensitive) against incidentId, status, severity, and monitoredTable. Returns a `{ matches: [...] }` envelope.",
    searchToolInputSchema(200),
    async (p) => {
      const apiId = requiredEnv("MONTECARLO_API_ID");
      const apiToken = requiredEnv("MONTECARLO_API_TOKEN");
      const incidents = await fetchIncidents(apiId, apiToken);
      const matches = filterMonteCarloIncidents(incidents, { query: p.query, limit: p.limit });
      return jsonResult({ matches });
    },
  );

  /**
   * Acknowledge and resolve are ONE mutation, `updateAlert`, with a different status, so they
   * share everything except their name, action type, description and that status.
   */
  function registerFeedbackTool(
    name: string,
    mutates: string,
    description: string,
    status: AlertStatusInput,
  ): void {
    registerWriteTool(
      name,
      {
        mutates,
        recoverable: true,
        scopeTargetOf: (p) => ({ kind: "incident", value: p.incidentId }),
      },
      description,
      z.object({ incidentId: z.string().min(1) }),
      async (p) => {
        const apiId = requiredEnv("MONTECARLO_API_ID");
        const apiToken = requiredEnv("MONTECARLO_API_TOKEN");
        await updateAlertStatus(apiId, apiToken, p.incidentId, status);
        return jsonResult({ status: "ok", incidentId: p.incidentId });
      },
    );
  }

  registerFeedbackTool(
    "montecarlo_incident_acknowledge",
    "montecarlo.incident.acknowledge",
    "Acknowledge a Monte Carlo incident (its alert UUID): sets the alert status to ACKNOWLEDGED.",
    "ACKNOWLEDGED",
  );
  registerFeedbackTool(
    "montecarlo_incident_resolve",
    "montecarlo.incident.resolve",
    "Resolve a Monte Carlo incident (its alert UUID): sets the alert status to FIXED.",
    "FIXED",
  );
}

// Exported so the bundled-connector registry can start this server explicitly: `import.meta.main`
// is false under an import, and the module must stay importable by tests without connecting stdio.
export async function startConnector(): Promise<void> {
  await runReadOnlyMcpConnector("nimbus-monte-carlo", registerMonteCarloTools);
}

if (import.meta.main) await startConnector();
