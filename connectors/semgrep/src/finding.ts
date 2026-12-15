import { z } from "zod";
import { createJsonGetter, envAuthHeaders, requiredEnv } from "../../../shared/env-json-api.ts";

export const SEMGREP_API = "https://semgrep.dev/api/v1";

/** The Web API token as a bearer header; shared by the reads and the triage POST. */
export const semgrepHeaders = envAuthHeaders({ env: "SEMGREP_TOKEN" });

export const semgrepGet = createJsonGetter({
  base: SEMGREP_API,
  label: "Semgrep",
  headers: semgrepHeaders,
});

export function requireSlug(): string {
  return requiredEnv("SEMGREP_DEPLOYMENT_SLUG");
}

/** Findings per page, and pages searched: the stated bound is the first 30 000 findings. */
const PAGE_SIZE = 3000;
const MAX_PAGES = 10;

/**
 * A finding id as a `number`, or `undefined`. A positive integer, or a string of digits, that lies
 * between 1 and `Number.MAX_SAFE_INTEGER` (checked with `BigInt`, so "9007199254740993" is refused
 * rather than rounded). `"00102"` is 102.
 */
export function parseFindingId(value: unknown): number | undefined {
  let big: bigint;
  if (typeof value === "number") {
    if (!Number.isInteger(value)) return undefined;
    big = BigInt(value);
  } else if (typeof value === "string" && /^[0-9]+$/.test(value)) {
    big = BigInt(value);
  } else {
    return undefined;
  }
  if (big < 1n || big > BigInt(Number.MAX_SAFE_INTEGER)) return undefined;
  return Number(big);
}

/** The id, normalized; throws on an id the schema should already have refused. */
export function findingIdOf(value: unknown): number {
  const id = parseFindingId(value);
  if (id === undefined) throw new Error("findingId must be a positive integer below 2^53");
  return id;
}

export const findingIdSchema = z
  .union([z.number(), z.string()])
  .refine((v) => parseFindingId(v) !== undefined, {
    message: "findingId must be a positive integer (or a string of digits) below 2^53",
  });

export const ISSUE_TYPES = ["sast", "sca"] as const;
export type IssueType = (typeof ISSUE_TYPES)[number];

/**
 * One finding by id. The findings list has no `ids` filter, so this pages
 * `findings?issue_type=<t>&page_size=3000&page=<n>` (no status filter) for pages 0 to 9 until the id
 * matches; a page shorter than 3000 ends the search. Not found within 30 000 findings throws.
 * `get` is the transport for each page: the read tool's, or the guarded one the triage pre-state uses.
 */
export async function findFinding(
  findingId: unknown,
  issueType: IssueType,
  get: (path: string) => Promise<unknown> = semgrepGet,
): Promise<Record<string, unknown>> {
  const id = findingIdOf(findingId);
  const slug = requireSlug();
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const search = new URLSearchParams({
      issue_type: issueType,
      page_size: String(PAGE_SIZE),
      page: String(page),
    });
    const root = await get(
      `/deployments/${encodeURIComponent(slug)}/findings?${search.toString()}`,
    );
    const findings = (root as { findings?: unknown } | null)?.findings;
    const list = Array.isArray(findings) ? findings : [];
    const hit = list.find(
      (f) => f !== null && typeof f === "object" && (f as { id?: unknown }).id === id,
    );
    if (hit !== undefined) return hit as Record<string, unknown>;
    if (list.length < PAGE_SIZE) break;
  }
  throw new Error(`Semgrep: finding ${String(id)} not found in the first 30000 findings`);
}
