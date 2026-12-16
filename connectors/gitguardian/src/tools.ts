import { z } from "zod";
import { type ConsentServer, createWriteToolRegistrar } from "../../../shared/consent-kit.ts";
import { matchesResult, searchToolInputSchema } from "../../../shared/mcp-search-tool.ts";
import {
  createRegisterSimpleTool,
  createZodToolRegistrar,
  mcpJsonResult as jsonResult,
} from "../../../shared/mcp-tool-kit.ts";
import { fieldsFromPaths, makeQueryFilter } from "../../../shared/search-filter.ts";
import { getList, getObject } from "./client.ts";
import { shapeIncident, shapeOccurrence } from "./shape.ts";
import {
  handleSetStatus,
  SET_STATUS_DESCRIPTION,
  setStatusArgs,
  setStatusConfig,
} from "./status.ts";

const STATUSES = ["IGNORED", "TRIGGERED", "ASSIGNED", "RESOLVED"] as const;
const SEVERITIES = ["critical", "high", "medium", "low", "info", "unknown"] as const;
const VALIDITIES = ["valid", "invalid", "failed_to_check", "no_checker", "unknown"] as const;
const ORDERINGS = [
  "id",
  "-id",
  "date",
  "-date",
  "resolved_at",
  "-resolved_at",
  "ignored_at",
  "-ignored_at",
  "risk_score",
  "-risk_score",
  "due_at",
  "-due_at",
] as const;

const INCIDENTS = "/incidents/secrets";
const OCCURRENCES = "/occurrences/secrets";
const DEFAULT_PER_PAGE = 50;
const SEARCH_PER_PAGE = 100;
const SEARCH_STATUSES = ["TRIGGERED", "ASSIGNED"] as const;

/** Tool names exposed by this connector — for contract/introspection tests. */
export const GITGUARDIAN_TOOL_NAMES = [
  "gitguardian_list",
  "gitguardian_get",
  "gitguardian_occurrence_list",
  "gitguardian_search",
  "gitguardian_incident_set_status",
] as const;

const perPage = z.number().int().min(1).max(100).optional();
const cursor = z.string().min(1).max(2048).optional();

const filterIncidents = makeQueryFilter(
  fieldsFromPaths(["incident_name", ["detector", "display_name"]]),
);

function set(q: URLSearchParams, key: string, value: string | undefined): void {
  if (value !== undefined) q.set(key, value);
}

export function registerGitguardianTools(
  server: ConsentServer & { tool: (...args: never) => unknown },
): void {
  const reg = createZodToolRegistrar(createRegisterSimpleTool(server));

  reg(
    "gitguardian_list",
    "List GitGuardian secret incidents (metadata only: status, severity, validity, detector, dates, assignee; never the secret, its hash or any share link). Each filter takes ONE value. Returns { incidents, next_cursor }; pass next_cursor back as `cursor` for the next page.",
    z.object({
      status: z.enum(STATUSES).optional(),
      severity: z.enum(SEVERITIES).optional(),
      validity: z.enum(VALIDITIES).optional(),
      date_after: z.string().min(1).max(64).optional(),
      date_before: z.string().min(1).max(64).optional(),
      ordering: z.enum(ORDERINGS).optional(),
      per_page: perPage,
      cursor,
    }),
    async (p) => {
      const q = new URLSearchParams();
      set(q, "status", p.status);
      set(q, "severity", p.severity);
      set(q, "validity", p.validity);
      set(q, "date_after", p.date_after);
      set(q, "date_before", p.date_before);
      set(q, "ordering", p.ordering);
      q.set("per_page", String(p.per_page ?? DEFAULT_PER_PAGE));
      set(q, "cursor", p.cursor);
      const page = await getList(INCIDENTS, q);
      return jsonResult({ incidents: page.rows.map(shapeIncident), next_cursor: page.nextCursor });
    },
  );

  reg(
    "gitguardian_get",
    "Fetch one GitGuardian secret incident by its integer id (metadata only, without occurrences; use gitguardian_occurrence_list for those).",
    z.object({ id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER) }),
    async (p) => {
      const q = new URLSearchParams({ with_occurrences: "0" });
      return jsonResult(shapeIncident(await getObject(`${INCIDENTS}/${String(p.id)}`, q)));
    },
  );

  reg(
    "gitguardian_occurrence_list",
    "List the occurrences of one GitGuardian incident (where it was found: source, commit, file path; never the matched text). Returns { occurrences, next_cursor }.",
    z.object({
      incident_id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
      per_page: perPage,
      cursor,
    }),
    async (p) => {
      const q = new URLSearchParams({ incident_id: String(p.incident_id) });
      q.set("per_page", String(p.per_page ?? DEFAULT_PER_PAGE));
      set(q, "cursor", p.cursor);
      const page = await getList(OCCURRENCES, q);
      return jsonResult({
        occurrences: page.rows.map(shapeOccurrence),
        next_cursor: page.nextCursor,
      });
    },
  );

  reg(
    "gitguardian_search",
    "Substring search over the open GitGuardian incidents (status TRIGGERED or ASSIGNED, one page of up to 100 of each). Matches `incident_name` and the detector's display name, case-insensitively. Returns a `{ matches: [...] }` envelope.",
    searchToolInputSchema(100),
    async (p) => {
      // Rows with a numeric id are merged by id; a row without one is kept as it arrived.
      const merged: Record<string, unknown>[] = [];
      const seen = new Set<number>();
      for (const status of SEARCH_STATUSES) {
        const q = new URLSearchParams({ status, per_page: String(SEARCH_PER_PAGE) });
        for (const row of (await getList(INCIDENTS, q)).rows) {
          const shaped = shapeIncident(row);
          const id = shaped["id"];
          if (typeof id === "number") {
            if (seen.has(id)) continue;
            seen.add(id);
          }
          merged.push(shaped);
        }
      }
      return matchesResult(merged, filterIncidents, p);
    },
  );

  const registerWriteTool = createWriteToolRegistrar(server, {
    connector: "gitguardian",
    scopeEnv: "NIMBUS_MCP_GITGUARDIAN_WRITE_SCOPE",
    scopeKinds: ["incident"],
  });

  registerWriteTool(
    "gitguardian_incident_set_status",
    setStatusConfig,
    SET_STATUS_DESCRIPTION,
    setStatusArgs,
    handleSetStatus,
  );
}
