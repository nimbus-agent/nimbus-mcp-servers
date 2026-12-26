import { z } from "zod";
import { createJsonGetter, requiredBaseUrl } from "../../../shared/env-json-api.ts";
import { guardedFetch } from "../../../shared/guarded-fetch.ts";
import { parseJsonRead } from "../../../shared/json-read.ts";
import { searchToolInputSchema } from "../../../shared/mcp-search-tool.ts";
import { mcpJsonResult as jsonResult } from "../../../shared/mcp-tool-kit.ts";
import type { ZodToolRegistrar } from "../../../shared/run-read-only-mcp-connector.ts";
import { filterPrefectDeployments } from "./search-filter.ts";

function apiBase(): string {
  return requiredBaseUrl("PREFECT_API_URL");
}

function authHeaders(): Record<string, string> {
  const headers: Record<string, string> = { Accept: "application/json" };
  // Prefect Cloud requires a Bearer API key; self-hosted Prefect Server may run
  // keyless, so an empty key is tolerated (the header is simply omitted).
  const apiKey = process.env["PREFECT_API_KEY"]?.trim();
  if (apiKey !== undefined && apiKey !== "") {
    headers["Authorization"] = `Bearer ${apiKey}`;
  }
  return headers;
}

const prefectGet = createJsonGetter({ base: apiBase, label: "Prefect", headers: authHeaders });

async function prefectListDeployments(offset: number, limit: number): Promise<unknown> {
  // The base comes from PREFECT_API_URL, and a self-hosted server has always been allowed plain http.
  const res = await guardedFetch(
    "Prefect",
    `${apiBase()}/deployments/filter`,
    {
      method: "POST",
      headers: { ...authHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({ limit, offset, sort: "CREATED_DESC" }),
    },
    // A filter POST is a read: a refused redirect says nothing was written.
    { requireSecureBase: false, read: true },
  );
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Prefect ${String(res.status)}: ${text.slice(0, 400)}`);
  }
  return parseJsonRead("Prefect", text);
}

function deploymentsFrom(root: unknown): unknown[] {
  return Array.isArray(root) ? root : [];
}

/** Tool names exposed by this connector — for contract/introspection tests. */
export const PREFECT_TOOL_NAMES = ["prefect_get", "prefect_list", "prefect_search"] as const;

export function registerPrefectTools(reg: ZodToolRegistrar): void {
  reg(
    "prefect_list",
    "List Prefect deployments (POST <api_url>/deployments/filter with a JSON body { limit, offset, sort: CREATED_DESC }). Prefect's list endpoints are POST-with-body filters, not GET query-string endpoints; the response is a bare JSON array of deployment objects. The optional offset arg (default 0) selects the page start; limit is fixed at 100.",
    z.object({
      offset: z.number().int().min(0).optional(),
    }),
    async (p) => {
      const offset = p.offset ?? 0;
      const root = await prefectListDeployments(offset, 100);
      return jsonResult({ items: deploymentsFrom(root) });
    },
  );

  reg(
    "prefect_get",
    "Fetch one Prefect deployment by its id (GET <api_url>/deployments/{id}). The id is the deployment UUID string. Returns the deployment object directly (NOT wrapped in an array). Throws when no deployment with that id exists.",
    z.object({
      id: z.string().min(1),
    }),
    async (p) => {
      return jsonResult(await prefectGet(`/deployments/${encodeURIComponent(p.id)}`));
    },
  );

  reg(
    "prefect_search",
    "Substring search across the first page of Prefect deployments. Matches the query (case-insensitive) against the deployment name, description, work pool, work queue, status, and tags. Returns a matches envelope.",
    searchToolInputSchema(100),
    async (p) => {
      const root = await prefectListDeployments(0, 100);
      const matches = filterPrefectDeployments(deploymentsFrom(root), {
        query: p.query,
        limit: p.limit,
      });
      return jsonResult({ matches });
    },
  );
}
