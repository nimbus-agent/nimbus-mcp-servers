import { z } from "zod";
import { type ConsentServer, createWriteToolRegistrar } from "../../../shared/consent-kit.ts";
import { cursorListInputSchema } from "../../../shared/cursor-list-tool.ts";
import { envAuthHeaders, requiredEnv } from "../../../shared/env-json-api.ts";
import { guardedFetch } from "../../../shared/guarded-fetch.ts";
import { parseJsonRead } from "../../../shared/json-read.ts";
import { searchToolInputSchema } from "../../../shared/mcp-search-tool.ts";
import { mcpJsonResult as jsonResult } from "../../../shared/mcp-tool-kit.ts";
import {
  runReadOnlyMcpConnector,
  type ZodToolRegistrar,
} from "../../../shared/run-read-only-mcp-connector.ts";
import { asRecord } from "../../../shared/search-filter.ts";
import { filterBigeyeIssues } from "./search-filter.ts";

/** Only ONE trailing slash is dropped here — not `requiredBaseUrl`'s strip-them-all. */
/** A self-hosted Bigeye may sit on plain http; what a redirect points at is still checked. */
const SELF_HOSTED = { requireSecureBase: false } as const;

function apiBase(): string {
  const v = requiredEnv("BIGEYE_BASE_URL");
  return v.endsWith("/") ? v.slice(0, -1) : v;
}

/**
 * Bigeye's API keys go in `Authorization: apikey <key>` — "you must prefix your API Key with
 * \"apikey \"" (https://docs.bigeye.com/docs/using-api-keys.md). A `Bearer` key is refused.
 */
const authHeader = envAuthHeaders({ env: "BIGEYE_API_KEY", scheme: "apikey" });

function stringOrNull(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}

/** `metricMetadata { schemaName, datasetName }` as `schema.table`; the table alone without a schema. */
function monitoredTable(metricMetadata: unknown): string | null {
  const m = asRecord(metricMetadata);
  const table = m?.["datasetName"];
  if (typeof table !== "string" || table === "") return null;
  const schema = m?.["schemaName"];
  return typeof schema === "string" && schema !== "" ? `${schema}.${table}` : table;
}

/**
 * One documented `Issue` (https://docs.bigeye.com/reference/issueservice_getissues-1.md) onto the
 * shape the Nimbus gateway's mapper reads (`bigeye-dq-mapping.ts`): the int32 `id` as the string
 * `issueId`. `slaStatus` and `anomaly` have no field on `Issue`, so they are null. Null for a row
 * without an integer id.
 */
function toIssue(row: unknown): Record<string, unknown> | null {
  const r = asRecord(row);
  const id = r?.["id"];
  if (r === undefined || typeof id !== "number" || !Number.isInteger(id)) return null;
  return {
    issueId: String(id),
    name: stringOrNull(r["name"]),
    summary: stringOrNull(r["summary"]),
    description: stringOrNull(r["description"]),
    status: stringOrNull(r["currentStatus"]),
    priority: stringOrNull(r["priority"]),
    openedTimeSeconds: stringOrNull(r["openedTimeSeconds"]),
    monitoredTable: monitoredTable(r["metricMetadata"]),
    slaStatus: null,
    anomaly: null,
  };
}

/** The `issue` list of a `GetIssuesResponse` (`{ issue: [...], paginationInfo }`), mapped. */
function issuesOf(parsed: unknown): Record<string, unknown>[] {
  const list = asRecord(parsed)?.["issue"];
  if (!Array.isArray(list)) return [];
  const out: Record<string, unknown>[] = [];
  for (const row of list) {
    const issue = toIssue(row);
    if (issue !== null) out.push(issue);
  }
  return out;
}

interface IssuesPage {
  readonly issues: Record<string, unknown>[];
  readonly nextCursor: string | null;
}

/**
 * One page of issues: `POST /api/v1/issues/fetch` with `{ pageSize, pageCursor? }`, answered by
 * `{ issue: [...], paginationInfo: { nextCursor } }`
 * (https://docs.bigeye.com/reference/issueservice_getissues-1.md).
 */
async function fetchIssuesPage(pageSize: number, pageCursor: string | null): Promise<IssuesPage> {
  // A read sent as a POST: its redirect is refused like a write's, and worded as a read's.
  const res = await guardedFetch(
    "Bigeye",
    `${apiBase()}/api/v1/issues/fetch`,
    {
      method: "POST",
      headers: { ...authHeader(), "Content-Type": "application/json" },
      body: JSON.stringify(pageCursor === null ? { pageSize } : { pageSize, pageCursor }),
    },
    { ...SELF_HOSTED, read: true },
  );
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Bigeye ${String(res.status)}: ${text.slice(0, 400)}`);
  }
  const parsed = parseJsonRead("Bigeye", text);
  const next = asRecord(asRecord(parsed)?.["paginationInfo"])?.["nextCursor"];
  return {
    issues: issuesOf(parsed),
    nextCursor: typeof next === "string" && next !== "" ? next : null,
  };
}

/** The largest int32, the type of `issueId` in `GET /api/v1/issues/{issueId}`. */
const INT32_MAX = 2_147_483_647;

/**
 * One issue: `GET /api/v1/issues/{issueId}`, answered by the same `{ issue: [...] }` envelope
 * (https://docs.bigeye.com/reference/issueservice_getissue-1.md). Undefined when it does not exist.
 */
async function fetchIssue(id: string): Promise<Record<string, unknown> | undefined> {
  // A non-integer, or an int32 overflow, cannot name an issue; nor does it reach the URL path.
  const issueId = int32Id(id);
  if (issueId === undefined) return undefined;
  const res = await guardedFetch(
    "Bigeye",
    `${apiBase()}/api/v1/issues/${issueId}`,
    { headers: authHeader() },
    SELF_HOSTED,
  );
  const text = await res.text();
  if (res.status === 404) return undefined;
  if (!res.ok) {
    throw new Error(`Bigeye ${String(res.status)}: ${text.slice(0, 400)}`);
  }
  return issuesOf(parseJsonRead("Bigeye", text)).find((issue) => issue["issueId"] === issueId);
}

/** An int32 issue id as its canonical decimal string, or undefined for anything else. */
function int32Id(id: string): string | undefined {
  if (!/^\d{1,10}$/.test(id) || Number(id) > INT32_MAX) return undefined;
  return String(Number(id));
}

/**
 * Set a Bigeye issue's status: `PUT /api/v1/issues/{issueId}` with `{ statusUpdate: { newStatus } }`
 * (https://docs.bigeye.com/reference/issueservice_updateissue-1.md). Never `POST /api/v1/issues`,
 * which is CREATE issue (https://docs.bigeye.com/reference/issueservice_createissue.md).
 */
async function updateIssueStatus(issueId: string, newStatus: string): Promise<void> {
  const id = int32Id(issueId);
  if (id === undefined) {
    throw new Error(`Bigeye issue id must be an int32: ${issueId}`);
  }
  const res = await guardedFetch(
    "Bigeye",
    `${apiBase()}/api/v1/issues/${id}`,
    {
      method: "PUT",
      headers: { ...authHeader(), "Content-Type": "application/json" },
      body: JSON.stringify({ statusUpdate: { newStatus } }),
    },
    SELF_HOSTED,
  );
  if (!res.ok) {
    throw new Error(
      `Bigeye updateIssue ${String(res.status)}: ${(await res.text()).slice(0, 400)}`,
    );
  }
}

export function registerBigeyeTools(reg: ZodToolRegistrar, server: unknown): void {
  // Despite the read-only helper's name, this connector exposes write tools. The consent
  // kit needs the real server, which the helper now passes through as its second argument.
  const registerWriteTool = createWriteToolRegistrar(server as ConsentServer, {
    connector: "bigeye",
    scopeEnv: "NIMBUS_MCP_BIGEYE_WRITE_SCOPE",
    scopeKinds: ["issue"],
  });

  reg(
    "bigeye_list",
    "List Bigeye data-quality issues (`POST /api/v1/issues/fetch`). Paginated: `cursor` (Bigeye's page cursor) + `limit` (default 200, max 500) → `{ items, nextCursor }`.",
    cursorListInputSchema(),
    async (p) => {
      const pageCursor =
        p.cursor === undefined || p.cursor === null || p.cursor === "" ? null : p.cursor;
      const page = await fetchIssuesPage(p.limit ?? 200, pageCursor);
      // A cursor that does not move would page forever; the gateway's drain stops on it too.
      const nextCursor = page.nextCursor === pageCursor ? null : page.nextCursor;
      return jsonResult({ items: page.issues, nextCursor });
    },
  );

  reg(
    "bigeye_get",
    "Fetch one Bigeye data-quality issue by its numeric id (`GET /api/v1/issues/{issueId}`). Throws when the issue is not found.",
    z.object({
      id: z.string().min(1),
    }),
    async (p) => {
      const found = await fetchIssue(p.id);
      if (found === undefined) {
        throw new Error(`Bigeye issue not found: ${p.id}`);
      }
      return jsonResult(found);
    },
  );

  reg(
    "bigeye_search",
    "Substring search across the first 500 Bigeye data-quality issues. Matches the query (case-insensitive) against issue name, summary, and description. Returns a `{ matches: [...] }` envelope.",
    searchToolInputSchema(200),
    async (p) => {
      const { issues } = await fetchIssuesPage(500, null);
      const matches = filterBigeyeIssues(issues, { query: p.query, limit: p.limit });
      return jsonResult({ matches });
    },
  );

  /**
   * Acknowledge and resolve are ONE request, `updateIssueStatus`, with a different status, so
   * they share everything except their name, action type, description and that status.
   */
  function registerStatusTool(
    name: string,
    mutates: string,
    description: string,
    status: "ISSUE_STATUS_ACKNOWLEDGED" | "ISSUE_STATUS_CLOSED",
  ): void {
    registerWriteTool(
      name,
      {
        mutates,
        recoverable: true,
        scopeTargetOf: (p) => ({ kind: "issue", value: p.issueId }),
      },
      description,
      z.object({ issueId: z.string().min(1) }),
      async (p) => {
        await updateIssueStatus(p.issueId, status);
        return jsonResult({ status: "ok", issueId: p.issueId });
      },
    );
  }

  registerStatusTool(
    "bigeye_issue_acknowledge",
    "bigeye.issue.acknowledge",
    "Acknowledge a Bigeye issue.",
    "ISSUE_STATUS_ACKNOWLEDGED",
  );
  registerStatusTool(
    "bigeye_issue_resolve",
    "bigeye.issue.resolve",
    "Resolve (close) a Bigeye issue.",
    "ISSUE_STATUS_CLOSED",
  );
}

// Exported so the bundled-connector registry can start this server explicitly: `import.meta.main`
// is false under an import, and the module must stay importable by tests without connecting stdio.
export async function startConnector(): Promise<void> {
  await runReadOnlyMcpConnector("nimbus-bigeye", registerBigeyeTools);
}

if (import.meta.main) await startConnector();
