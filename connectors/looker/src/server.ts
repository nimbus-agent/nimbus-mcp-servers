import { z } from "zod";
import { type ConsentServer, createWriteToolRegistrar } from "../../../shared/consent-kit.ts";
import { cursorListInputSchema } from "../../../shared/cursor-list-tool.ts";
import { requiredBaseUrl, requiredEnv } from "../../../shared/env-json-api.ts";
import { guardedFetch } from "../../../shared/guarded-fetch.ts";
import { parseJsonRead } from "../../../shared/json-read.ts";
import { searchToolInputSchema } from "../../../shared/mcp-search-tool.ts";
import { mcpJsonResult as jsonResult } from "../../../shared/mcp-tool-kit.ts";
import {
  runReadOnlyMcpConnector,
  type ZodToolRegistrar,
} from "../../../shared/run-read-only-mcp-connector.ts";
import { asRecord } from "../../../shared/search-filter.ts";
import { filterLookerDashboards } from "./search-filter.ts";

function apiBase(): string {
  return requiredBaseUrl("LOOKER_BASE_URL");
}

/** A self-hosted Looker may sit on plain http; what a redirect points at is still checked. */
const SELF_HOSTED = { requireSecureBase: false } as const;
/** The login is a POST that writes nothing: its redirect is refused, and worded as a read's. */
const LOGIN = { ...SELF_HOSTED, read: true } as const;

/**
 * Every Looker request goes through here, so neither the client secret of the login nor the
 * access token of a later call is ever sent to an origin a redirect names.
 */
function lookerFetch(
  url: string,
  init: RequestInit,
  options: typeof SELF_HOSTED | typeof LOGIN = SELF_HOSTED,
): Promise<Response> {
  return guardedFetch("Looker", url, init, options);
}

async function lookerLogin(): Promise<string> {
  const base = apiBase();
  const clientId = encodeURIComponent(requiredEnv("LOOKER_CLIENT_ID"));
  const clientSecret = encodeURIComponent(requiredEnv("LOOKER_CLIENT_SECRET"));
  const body = `client_id=${clientId}&client_secret=${clientSecret}`;
  const res = await lookerFetch(
    `${base}/api/4.0/login`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body,
    },
    LOGIN,
  );
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Looker login ${String(res.status)}: ${text.slice(0, 400)}`);
  }
  const root = asRecord(parseJsonRead("Looker", text));
  const token = typeof root?.["access_token"] === "string" ? root["access_token"] : null;
  if (token === null || token === "") {
    throw new Error("Looker login response missing access_token");
  }
  return token;
}

/** GET a Looker collection as a bare array. With a `page`, adds `?limit&offset`; else the default page. */
async function getArray(
  token: string,
  path: string,
  page?: { limit: number; offset: number },
): Promise<unknown[]> {
  const base = apiBase();
  const qs = page === undefined ? "" : `?limit=${page.limit}&offset=${page.offset}`;
  const res = await lookerFetch(`${base}${path}${qs}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Looker ${path} ${String(res.status)}: ${text.slice(0, 400)}`);
  }
  const parsed = parseJsonRead("Looker", text);
  return Array.isArray(parsed) ? parsed : [];
}

async function listDashboards(token: string): Promise<unknown[]> {
  return getArray(token, "/api/4.0/dashboards");
}

/** Resolve an opaque offset cursor; null / "" / undefined → 0. */
function offsetCursor(cursor: string | null | undefined): number {
  return cursor === null || cursor === undefined || cursor === ""
    ? 0
    : Math.max(0, Number.parseInt(cursor, 10) || 0);
}

const PAGE_LIMIT_DEFAULT = 200;
const PAGE_LIMIT_MAX = 500;

/** The collections exposed as an offset-cursor listing. */
const PAGINATED_LISTS = [
  {
    tool: "looker_list",
    path: "/api/4.0/dashboards",
    description:
      "List Looker dashboards (`GET /api/4.0/dashboards`). Requires a client-credentials login first. Paginated: `cursor` (opaque offset) + `limit` (default 200, max 500) → `{ items, nextCursor }`.",
  },
  {
    tool: "looker_models_list",
    path: "/api/4.0/lookml_models",
    description:
      "List LookML models (`GET /api/4.0/lookml_models`) for dashboard→table lineage. Paginated: `cursor` (opaque offset) + `limit` (default 200, max 500) → `{ items, nextCursor }`. Returns raw models (explores/views nested); the gateway flattens them.",
  },
] as const;

export function registerLookerTools(reg: ZodToolRegistrar, server: unknown): void {
  // Despite the read-only helper's name, this connector exposes write tools. The consent
  // kit needs the real server, which the helper now passes through as its second argument.
  const registerWriteTool = createWriteToolRegistrar(server as ConsentServer, {
    connector: "looker",
    scopeEnv: "NIMBUS_MCP_LOOKER_WRITE_SCOPE",
    scopeKinds: ["resource"],
  });

  // Both listings are the same offset-cursor page over a different collection.
  for (const { tool, path, description } of PAGINATED_LISTS) {
    reg(tool, description, cursorListInputSchema(PAGE_LIMIT_MAX), async (p) => {
      const limit = p.limit ?? PAGE_LIMIT_DEFAULT;
      const offset = offsetCursor(p.cursor);
      const items = await getArray(await lookerLogin(), path, { limit, offset });
      return jsonResult({
        items,
        nextCursor: items.length === limit ? String(offset + limit) : null,
      });
    });
  }

  reg(
    "looker_get",
    "Fetch one Looker dashboard by its id. Throws when no dashboard with that id exists.",
    z.object({
      id: z.string().min(1),
    }),
    async (p) => {
      const token = await lookerLogin();
      const dashboards = await listDashboards(token);
      const found = dashboards.find((d) => asRecord(d)?.["id"] === p.id);
      if (found === undefined) {
        throw new Error(`Looker dashboard not found: ${p.id}`);
      }
      return jsonResult(found);
    },
  );

  reg(
    "looker_search",
    "Substring search across Looker dashboards. Matches the query (case-insensitive) against dashboard title and id. Returns a `{ matches: [...] }` envelope.",
    searchToolInputSchema(200),
    async (p) => {
      const token = await lookerLogin();
      const dashboards = await listDashboards(token);
      const matches = filterLookerDashboards(dashboards, { query: p.query, limit: p.limit });
      return jsonResult({ matches });
    },
  );

  registerWriteTool(
    "looker_datagroup_trigger",
    {
      mutates: "looker.datagroup.trigger",
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "resource", value: p.datagroupId }),
    },
    "Invalidate a Looker datagroup to force a PDT/cache rebuild (`PATCH /api/4.0/datagroups/{datagroupId}`). Sets `stale_before` to the current epoch so all cached results are considered stale. Requires HITL approval.",
    z.object({
      datagroupId: z.string().min(1),
    }),
    async (p) => {
      const token = await lookerLogin();
      const base = apiBase();
      const epochSeconds = Math.floor(Date.now() / 1000);
      const res = await lookerFetch(
        `${base}/api/4.0/datagroups/${encodeURIComponent(p.datagroupId)}`,
        {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({ stale_before: epochSeconds }),
        },
      );
      const text = await res.text();
      if (!res.ok) {
        throw new Error(`Looker datagroup trigger ${res.status}: ${text.slice(0, 400)}`);
      }
      return jsonResult({ status: "ok", datagroupId: p.datagroupId });
    },
  );

  registerWriteTool(
    "looker_schedule_run_once",
    {
      mutates: "looker.schedule.run_once",
      // The plan can deliver a report to its recipients, and a delivery cannot be recalled. What
      // the audit record holds is which plan was run; no request is made to capture more.
      // (looker_datagroup_trigger stays recoverable: a stale cache just rebuilds.)
      recoverable: false,
      capturePreState: (p) => Promise.resolve({ scheduledPlanId: p.scheduledPlanId }),
      scopeTargetOf: (p) => ({ kind: "resource", value: p.scheduledPlanId }),
    },
    "Run a Looker scheduled plan immediately (`POST /api/4.0/scheduled_plans/{scheduledPlanId}/run_once`). Triggers a one-off execution of the plan outside its normal schedule. Requires HITL approval.",
    z.object({
      scheduledPlanId: z.string().min(1),
    }),
    async (p) => {
      const token = await lookerLogin();
      const base = apiBase();
      const res = await lookerFetch(
        `${base}/api/4.0/scheduled_plans/${encodeURIComponent(p.scheduledPlanId)}/run_once`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({}),
        },
      );
      const text = await res.text();
      if (!res.ok) {
        throw new Error(`Looker schedule run_once ${res.status}: ${text.slice(0, 400)}`);
      }
      return jsonResult({ status: "queued", scheduledPlanId: p.scheduledPlanId });
    },
  );
}

// Exported so the bundled-connector registry can start this server explicitly: `import.meta.main`
// is false under an import, and the module must stay importable by tests without connecting stdio.
export async function startConnector(): Promise<void> {
  await runReadOnlyMcpConnector("nimbus-looker", registerLookerTools);
}

if (import.meta.main) await startConnector();
