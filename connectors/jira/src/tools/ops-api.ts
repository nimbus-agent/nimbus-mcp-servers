/** The Jira Service Management operations API: finding the site's cloud id, and its alert requests. */

import { z } from "zod";
import { fetchAtlassianBasicAuthJsonText } from "../../../../shared/atlassian-json-fetch.ts";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import { type HttpText, type JiraConfig, requireJiraConfig } from "./rest.ts";

const OPS_API_ROOT = "https://api.atlassian.com/jsm/ops/api";

/** A cloud id is a UUID. It enters a URL path, so anything else is refused, not encoded. */
const CLOUD_ID_PATTERN = /^[0-9a-f-]{36}$/i;

/** Discovered cloud ids, per site, for the life of the process. */
const discoveredCloudIds = new Map<string, string>();

/** Test seam: forget discovered cloud ids. */
export function resetJiraCloudIdCacheForTests(): void {
  discoveredCloudIds.clear();
}

function assertCloudId(value: unknown, source: string): string {
  if (typeof value !== "string" || !CLOUD_ID_PATTERN.test(value)) {
    throw new Error(
      `${source} did not give a valid Jira cloud id; set JIRA_CLOUD_ID to the site's cloud id`,
    );
  }
  return value;
}

/** A request is never allowed to follow a redirect: the credential goes only where it was aimed. */
function refuseRedirect(what: string, res: HttpText): HttpText {
  if (res.status >= 300 && res.status < 400) {
    throw new Error(
      `${what} answered ${String(res.status)} with a redirect; refused (for a write, it may or may not have been applied)`,
    );
  }
  return res;
}

function isAtlassianCloudHost(baseUrl: string): boolean {
  try {
    // https only: over plain http an on-path attacker could answer tenant_info with another tenant's id.
    const u = new URL(baseUrl);
    return u.protocol === "https:" && u.hostname.toLowerCase().endsWith(".atlassian.net");
  } catch {
    return false;
  }
}

/**
 * The site's cloud id: `JIRA_CLOUD_ID` when set, else `GET {site}/_edge/tenant_info` once per
 * process per site, only for an `*.atlassian.net` base (Atlassian's documented lookup, sent with the same Basic header as every other Jira call,
 * so the credential goes only to the host it already goes to). Fails closed: no id, no ops call.
 */
async function resolveCloudId(cfg: JiraConfig): Promise<string> {
  const configured = process.env["JIRA_CLOUD_ID"]?.trim();
  if (configured !== undefined && configured !== "") {
    return assertCloudId(configured, "JIRA_CLOUD_ID");
  }
  const cached = discoveredCloudIds.get(cfg.baseUrl);
  if (cached !== undefined) return cached;
  // tenant_info is an Atlassian Cloud endpoint. A Data Center or proxied site has none, so no
  // request is made to guess: the owner names the cloud id.
  if (!isAtlassianCloudHost(cfg.baseUrl)) {
    throw new Error(
      "JIRA_CLOUD_ID is required: JIRA_BASE_URL is not an *.atlassian.net site, so the cloud id cannot be discovered",
    );
  }
  const res = refuseRedirect(
    "Jira tenant_info",
    await fetchAtlassianBasicAuthJsonText(
      `${cfg.baseUrl}/_edge/tenant_info`,
      cfg.email,
      cfg.token,
      {
        redirect: "manual",
      },
      "Jira tenant_info",
    ),
  );
  if (!res.ok) {
    throw new Error(
      `Jira tenant_info ${String(res.status)}: could not discover the cloud id; set JIRA_CLOUD_ID`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(res.text);
  } catch {
    throw new Error("Jira tenant_info was not JSON; set JIRA_CLOUD_ID to the site's cloud id");
  }
  const id = assertCloudId((parsed as { cloudId?: unknown } | null)?.cloudId, "Jira tenant_info");
  discoveredCloudIds.set(cfg.baseUrl, id);
  return id;
}

/** One JSM Operations request: `https://api.atlassian.com/jsm/ops/api/{cloudId}/v1{path}`. */
export async function opsFetch(
  cfg: JiraConfig,
  path: string,
  init?: RequestInit,
): Promise<HttpText> {
  const cloudId = await resolveCloudId(cfg);
  const res = await fetchAtlassianBasicAuthJsonText(
    `${OPS_API_ROOT}/${cloudId}/v1${path}`,
    cfg.email,
    cfg.token,
    { ...init, redirect: "manual" },
    "Jira Operations",
  );
  return refuseRedirect("Jira Operations", res);
}

/** Ids that reach a path: the documented alert id, and request ids, are plain tokens. */
export const opsIdPattern = /^[A-Za-z0-9_-]{1,128}$/;

export const alertIdSchema = z.object({
  alertId: z
    .string()
    .regex(opsIdPattern, "the alert id (not a tinyId or alias): letters, digits, '_' and '-'"),
});

/** What the audit record needs to understand an alert before it was acknowledged or closed. */
export async function alertPreState(parsed: { alertId: string }): Promise<Record<string, unknown>> {
  const res = await opsFetch(requireJiraConfig(), `/alerts/${encodeURIComponent(parsed.alertId)}`);
  if (!res.ok) {
    throw new Error(`Jira Operations ${String(res.status)}: ${res.text.slice(0, 200)}`);
  }
  const alert = JSON.parse(res.text) as Record<string, unknown>;
  return {
    status: alert["status"],
    acknowledged: alert["acknowledged"],
    message: alert["message"],
    priority: alert["priority"],
  };
}

/** The 202 body of an async alert action, without claiming the action has happened. */
export function acceptedResult(res: HttpText): ReturnType<typeof jsonResult> {
  if (!res.ok) {
    throw new Error(`Jira Operations ${String(res.status)}: ${res.text.slice(0, 400)}`);
  }
  // A 2xx means Atlassian accepted the request; a body that is not JSON must not turn that into
  // an error the owner would read as "nothing happened" and retry.
  let body: { requestId?: unknown; took?: unknown } = {};
  if (res.text !== "") {
    try {
      const parsed: unknown = JSON.parse(res.text);
      if (parsed !== null && typeof parsed === "object") body = parsed;
    } catch {
      body = {};
    }
  }
  return jsonResult({
    status: "accepted",
    requestId: typeof body.requestId === "string" ? body.requestId : null,
    took: body.took,
  });
}
