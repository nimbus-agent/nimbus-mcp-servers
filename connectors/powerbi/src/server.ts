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
import { filterPowerBiReports } from "./search-filter.ts";

async function fetchAccessToken(
  tenantId: string,
  clientId: string,
  clientSecret: string,
): Promise<string> {
  const url = `https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`;
  const body =
    `grant_type=client_credentials` +
    `&client_id=${encodeURIComponent(clientId)}` +
    `&client_secret=${encodeURIComponent(clientSecret)}` +
    `&scope=${encodeURIComponent("https://analysis.windows.net/powerbi/api/.default")}`;
  // The token request is a POST that writes nothing: a redirect is refused, so the client secret
  // goes to login.microsoftonline.com and nowhere else.
  const res = await guardedFetch(
    "Power BI",
    url,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body,
    },
    { read: true },
  );
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Power BI token error ${String(res.status)}: ${text.slice(0, 400)}`);
  }
  const root = asRecord(JSON.parse(text) as unknown);
  if (root === undefined) {
    throw new Error("Power BI token response: unexpected shape");
  }
  const token = root["access_token"];
  if (typeof token !== "string" || token === "") {
    throw new Error("Power BI token response: missing access_token");
  }
  return token;
}

const POWERBI_API_BASE = "https://api.powerbi.com";

/** Mint an AAD access token from the connector's client-credentials env. */
async function accessToken(): Promise<string> {
  return fetchAccessToken(
    requiredEnv("POWERBI_TENANT_ID"),
    requiredEnv("POWERBI_CLIENT_ID"),
    requiredEnv("POWERBI_CLIENT_SECRET"),
  );
}

async function listReports(accessToken: string): Promise<unknown[]> {
  const res = await guardedFetch("Power BI", "https://api.powerbi.com/v1.0/myorg/reports", {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Power BI reports error ${String(res.status)}: ${text.slice(0, 400)}`);
  }
  const value = asRecord(JSON.parse(text) as unknown)?.["value"];
  return Array.isArray(value) ? value : [];
}

/** Fetch a dataset's table names for lineage (`GET /datasets/{id}/tables`); empty on any failure. */
async function fetchDatasetTables(accessToken: string, datasetId: string): Promise<string[]> {
  const res = await guardedFetch(
    "Power BI",
    `https://api.powerbi.com/v1.0/myorg/datasets/${encodeURIComponent(datasetId)}/tables`,
    { headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" } },
  );
  if (!res.ok) return [];
  const value = asRecord(JSON.parse(await res.text()) as unknown)?.["value"];
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    const name = asRecord(item)?.["name"];
    if (typeof name === "string" && name !== "") out.push(name);
  }
  return out;
}

/** Attach each report's dataset-table refs in-session, so the gateway never makes a second credentialed call. */
async function expandReport(accessToken: string, report: unknown): Promise<unknown> {
  const r = asRecord(report);
  if (r === undefined) return report;
  const datasetId = r["datasetId"];
  const datasetTables =
    typeof datasetId === "string" && datasetId !== ""
      ? await fetchDatasetTables(accessToken, datasetId)
      : [];
  return { ...r, datasetTables };
}

/**
 * Queue a refresh by POSTing `{ notifyOption: "NoNotification" }` to a `…/refreshes` URL. Power BI
 * answers 202 and refreshes asynchronously; a failure throws `Power BI <what> refresh <status>`.
 */
async function queueRefresh(
  accessToken: string,
  url: string,
  what: "dataset" | "dataflow",
): Promise<void> {
  const res = await guardedFetch("Power BI", url, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ notifyOption: "NoNotification" }),
  });
  if (!res.ok) {
    throw new Error(
      `Power BI ${what} refresh ${String(res.status)}: ${(await res.text()).slice(0, 400)}`,
    );
  }
}

export function registerPowerBiTools(reg: ZodToolRegistrar, server: unknown): void {
  // Despite the read-only helper's name, this connector exposes write tools. The consent
  // kit needs the real server, which the helper now passes through as its second argument.
  const registerWriteTool = createWriteToolRegistrar(server as ConsentServer, {
    connector: "powerbi",
    scopeEnv: "NIMBUS_MCP_POWERBI_WRITE_SCOPE",
    scopeKinds: ["workspace"],
  });

  reg(
    "powerbi_list",
    "List Power BI reports (`GET /v1.0/myorg/reports`), each expanded with its dataset-table refs for lineage. The reports endpoint returns the full org list in one response and has no reliable server paging, so this is a single fetch returning ALL reports with `nextCursor: null` (`cursor`/`limit` are accepted for `_list` API symmetry but never truncate).",
    cursorListInputSchema(),
    async (_p) => {
      const token = await accessToken();
      // Return EVERY report: slicing to `limit` would silently drop reports (nextCursor is null, so
      // the gateway drain stops) and lose them from the index for orgs with many reports.
      const reports = await listReports(token);
      const items = await Promise.all(reports.map((r) => expandReport(token, r)));
      return jsonResult({ items, nextCursor: null });
    },
  );

  reg(
    "powerbi_get",
    "Fetch one Power BI report by its id. Throws when the report is not found.",
    z.object({
      id: z.string().min(1),
    }),
    async (p) => {
      const reports = await listReports(await accessToken());
      const found = reports.find((r) => asRecord(r)?.["id"] === p.id);
      if (found === undefined) {
        throw new Error(`Power BI report not found: ${p.id}`);
      }
      return jsonResult(found);
    },
  );

  reg(
    "powerbi_search",
    "Substring search across Power BI reports. Matches the query (case-insensitive) against report name and description. Returns a `{ matches: [...] }` envelope.",
    searchToolInputSchema(200),
    async (p) => {
      const reports = await listReports(await accessToken());
      const matches = filterPowerBiReports(reports, { query: p.query, limit: p.limit });
      return jsonResult({ matches });
    },
  );

  registerWriteTool(
    "powerbi_dataset_refresh",
    {
      mutates: "powerbi.dataset.refresh",
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "workspace", value: p.groupId ?? "my-workspace" }),
    },
    "Trigger a dataset refresh. groupId optional (omit for My Workspace). Async (202).",
    // groupId is nullish: indexed dashboard metadata stores `null` for "My Workspace" reports, and
    // Zod `.optional()` would reject a literal null — `.nullish()` accepts both null and undefined.
    z.object({ groupId: z.string().min(1).nullish(), datasetId: z.string().min(1) }),
    async (p) => {
      const token = await accessToken();
      // Narrow to a non-empty string in a local so encodeURIComponent sees `string` (not nullish).
      const group =
        p.groupId === undefined || p.groupId === null || p.groupId === "" ? undefined : p.groupId;
      const datasetUrl =
        group === undefined
          ? `${POWERBI_API_BASE}/v1.0/myorg/datasets/${encodeURIComponent(p.datasetId)}/refreshes`
          : `${POWERBI_API_BASE}/v1.0/myorg/groups/${encodeURIComponent(group)}/datasets/${encodeURIComponent(p.datasetId)}/refreshes`;
      await queueRefresh(token, datasetUrl, "dataset");
      return jsonResult({
        status: "queued",
        ...(group === undefined ? {} : { groupId: group }),
        datasetId: p.datasetId,
      });
    },
  );

  registerWriteTool(
    "powerbi_dataflow_refresh",
    {
      mutates: "powerbi.dataflow.refresh",
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "workspace", value: p.groupId ?? "my-workspace" }),
    },
    "Trigger a dataflow refresh. Async (202).",
    z.object({ groupId: z.string().min(1), dataflowId: z.string().min(1) }),
    async (p) => {
      const token = await accessToken();
      const url = `${POWERBI_API_BASE}/v1.0/myorg/groups/${encodeURIComponent(p.groupId)}/dataflows/${encodeURIComponent(p.dataflowId)}/refreshes`;
      await queueRefresh(token, url, "dataflow");
      return jsonResult({ status: "queued", groupId: p.groupId, dataflowId: p.dataflowId });
    },
  );
}

// Exported so the bundled-connector registry can start this server explicitly: `import.meta.main`
// is false under an import, and the module must stay importable by tests without connecting stdio.
export async function startConnector(): Promise<void> {
  await runReadOnlyMcpConnector("nimbus-powerbi", registerPowerBiTools);
}

if (import.meta.main) await startConnector();
