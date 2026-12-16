import { z } from "zod";
import { type ConsentServer, createWriteToolRegistrar } from "../../../shared/consent-kit.ts";
import { matchesResult, searchToolInputSchema } from "../../../shared/mcp-search-tool.ts";
import {
  createRegisterSimpleTool,
  createZodToolRegistrar,
  mcpJsonResult as jsonResult,
} from "../../../shared/mcp-tool-kit.ts";
import { findFinding, findingIdSchema, ISSUE_TYPES, requireSlug, semgrepGet } from "./finding.ts";
import { filterSemgrepFindings } from "./search-filter.ts";
import { handleTriage, TRIAGE_DESCRIPTION, triageArgs, triageConfig } from "./triage.ts";

const SEVERITIES = ["critical", "high", "medium", "low", "info"] as const;
const STATUSES = ["open", "ignored", "fixed", "removed"] as const;

/** Tool names exposed by this connector — for contract/introspection tests. */
export const SEMGREP_TOOL_NAMES = [
  "semgrep_list",
  "semgrep_get",
  "semgrep_search",
  "semgrep_finding_triage",
] as const;

export function registerSemgrepTools(
  server: ConsentServer & { tool: (...args: never) => unknown },
): void {
  const reg = createZodToolRegistrar(createRegisterSimpleTool(server));

  reg(
    "semgrep_list",
    "List Semgrep deployments, or open findings for the configured deployment. When called without filters, returns the user's deployments (`/deployments`). Provide a `severity` or `status` filter to query findings under the deployment slug from `SEMGREP_DEPLOYMENT_SLUG` env.",
    z.object({
      severity: z.array(z.enum(SEVERITIES)).min(1).optional(),
      status: z.array(z.enum(STATUSES)).min(1).optional(),
      repository: z.string().min(1).optional(),
      limit: z.number().int().min(1).max(500).optional(),
    }),
    async (p) => {
      if (p.severity === undefined && p.status === undefined && p.repository === undefined) {
        return jsonResult(await semgrepGet("/deployments"));
      }
      const slug = requireSlug();
      const search = new URLSearchParams({
        page_size: String(p.limit ?? 100),
      });
      if (p.severity !== undefined && p.severity.length > 0) {
        search.set("severities", p.severity.join(","));
      }
      if (p.status !== undefined && p.status.length > 0) {
        search.set("statuses", p.status.join(","));
      }
      if (p.repository !== undefined) {
        search.set("repos", p.repository);
      }
      const path = `/deployments/${encodeURIComponent(slug)}/findings?${search.toString()}`;
      return jsonResult(await semgrepGet(path));
    },
  );

  reg(
    "semgrep_get",
    "Fetch one Semgrep finding by id from the configured deployment. The findings list has no id filter, so this pages through up to 30000 findings of the given `issue_type` (sast by default, or sca) until the id matches; it throws when the finding is not among them.",
    z.object({
      findingId: findingIdSchema,
      issue_type: z.enum(ISSUE_TYPES).default("sast"),
    }),
    async (p) => jsonResult(await findFinding(p.findingId, p.issue_type)),
  );

  reg(
    "semgrep_search",
    "Substring search across the deployment's open findings. Matches the query against `rule_name`, `rule_message`, `location.file_path`, and `repository.name` (case-insensitive). Returns a `{ matches: [...] }` envelope.",
    searchToolInputSchema(200),
    async (p) => {
      const slug = requireSlug();
      const search = new URLSearchParams({
        statuses: "open",
        page_size: "500",
      });
      const path = `/deployments/${encodeURIComponent(slug)}/findings?${search.toString()}`;
      const root = await semgrepGet(path);
      const findings = (root as { findings?: unknown[] } | null)?.findings;
      return matchesResult(findings, filterSemgrepFindings, p);
    },
  );

  const registerWriteTool = createWriteToolRegistrar(server, {
    connector: "semgrep",
    scopeEnv: "NIMBUS_MCP_SEMGREP_WRITE_SCOPE",
    scopeKinds: ["finding"],
  });

  registerWriteTool(
    "semgrep_finding_triage",
    triageConfig,
    TRIAGE_DESCRIPTION,
    triageArgs,
    handleTriage,
  );
}
