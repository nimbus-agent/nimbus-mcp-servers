import { z } from "zod";
import { createJsonGetter, envAuthHeaders } from "../../../shared/env-json-api.ts";
import { guardedFetch } from "../../../shared/guarded-fetch.ts";
import { matchesResult } from "../../../shared/mcp-search-tool.ts";
import { mcpJsonResult as jsonResult } from "../../../shared/mcp-tool-kit.ts";
import type { ZodToolRegistrar } from "../../../shared/run-read-only-mcp-connector.ts";
import { filterSnykAggregatedIssues } from "./search-filter.ts";

const SNYK_API = "https://api.snyk.io";

/** Snyk wants the lowercase `token` scheme. Shared with `snykPost` below. */
const authHeader = envAuthHeaders({ env: "SNYK_TOKEN", scheme: "token" });

const snykGet = createJsonGetter({
  base: SNYK_API,
  label: "Snyk",
  headers: authHeader,
});

async function snykPost(path: string, body: unknown): Promise<unknown> {
  // Every Snyk POST here is a query (this connector has no writes), so a refused redirect says so.
  const res = await guardedFetch(
    "Snyk",
    `${SNYK_API}${path}`,
    {
      method: "POST",
      headers: { ...authHeader(), "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
    { read: true },
  );
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Snyk ${String(res.status)}: ${text.slice(0, 400)}`);
  }
  if (text.trim() === "") {
    return {};
  }
  return JSON.parse(text) as unknown;
}

/** Every severity Snyk reports: `snyk_list`'s default filter, and the one get/search always use. */
const ALL_SEVERITIES: readonly string[] = ["critical", "high", "medium", "low"];

/**
 * One project's aggregated issues (`POST …/aggregated-issues`): vulnerability and licence issues
 * of the given severities that are neither ignored nor patched.
 */
async function aggregatedIssues(
  orgId: string,
  projectId: string,
  severities: readonly string[] = ALL_SEVERITIES,
): Promise<unknown> {
  const body = {
    filters: {
      severities,
      types: ["vuln", "license"],
      ignored: false,
      patched: false,
    },
  };
  const path = `/v1/org/${encodeURIComponent(orgId)}/project/${encodeURIComponent(projectId)}/aggregated-issues`;
  return snykPost(path, body);
}

/** Tool names exposed by this connector — for contract/introspection tests. */
export const SNYK_TOOL_NAMES = ["snyk_list", "snyk_get", "snyk_search"] as const;

export function registerSnykTools(reg: ZodToolRegistrar): void {
  reg(
    "snyk_list",
    "List Snyk projects for an org, or aggregated issues for a project. When projectId is omitted, returns the org's project list. Severities default to all four (critical/high/medium/low).",
    z.object({
      orgId: z.string().min(1),
      projectId: z.string().min(1).optional(),
      severities: z
        .array(z.enum(["critical", "high", "medium", "low"]))
        .min(1)
        .optional(),
      limit: z.number().int().min(1).max(1000).optional(),
    }),
    async (p) => {
      if (p.projectId === undefined) {
        const data = await snykGet(`/v1/org/${encodeURIComponent(p.orgId)}/projects`);
        if (p.limit !== undefined && data !== null && typeof data === "object") {
          const projects = (data as { projects?: unknown[] }).projects;
          if (Array.isArray(projects) && projects.length > p.limit) {
            return jsonResult({
              ...(data as Record<string, unknown>),
              projects: projects.slice(0, p.limit),
            });
          }
        }
        return jsonResult(data);
      }
      const data = await aggregatedIssues(p.orgId, p.projectId, p.severities);
      if (p.limit !== undefined && data !== null && typeof data === "object") {
        const issues = (data as { issues?: unknown[] }).issues;
        if (Array.isArray(issues) && issues.length > p.limit) {
          return jsonResult({
            ...(data as Record<string, unknown>),
            issues: issues.slice(0, p.limit),
          });
        }
      }
      return jsonResult(data);
    },
  );

  reg(
    "snyk_get",
    "Fetch one Snyk issue by id from an org + project. Returns the aggregated-issue envelope for the matching `issue.id`; throws when no match is found.",
    z.object({
      orgId: z.string().min(1),
      projectId: z.string().min(1),
      issueId: z.string().min(1),
    }),
    async (p) => {
      const root = await aggregatedIssues(p.orgId, p.projectId);
      const issues = (root as { issues?: unknown[] } | null)?.issues;
      if (!Array.isArray(issues)) {
        throw new TypeError(`Snyk: project ${p.projectId} returned no issues envelope`);
      }
      const match = issues.find((it) => {
        if (it === null || typeof it !== "object") {
          return false;
        }
        const id = (it as { id?: unknown }).id;
        return typeof id === "string" && id === p.issueId;
      });
      if (match === undefined) {
        throw new Error(`Snyk: issue ${p.issueId} not found in project ${p.projectId}`);
      }
      return jsonResult(match);
    },
  );

  reg(
    "snyk_search",
    "Substring search across a project's aggregated issues. Matches the query against `issueData.title`, `issueData.cve`, and `pkgName` (case-insensitive). Returns a `{ matches: [...] }` envelope.",
    z.object({
      orgId: z.string().min(1),
      projectId: z.string().min(1),
      query: z.string().min(1),
      limit: z.number().int().min(1).max(200).optional(),
    }),
    async (p) => {
      const root = await aggregatedIssues(p.orgId, p.projectId);
      const issues = (root as { issues?: unknown[] } | null)?.issues;
      return matchesResult(issues, filterSnykAggregatedIssues, p);
    },
  );
}
