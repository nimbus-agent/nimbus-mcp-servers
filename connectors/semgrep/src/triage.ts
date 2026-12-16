import { z } from "zod";
import type { WriteToolConfig } from "../../../shared/consent-kit.ts";
import { guardedFetch } from "../../../shared/guarded-fetch.ts";
import { mcpJsonResult as jsonResult, type McpListResult } from "../../../shared/mcp-tool-kit.ts";
import { cappedString } from "../../../shared/pre-state.ts";
import {
  findFinding,
  findingIdOf,
  findingIdSchema,
  ISSUE_TYPES,
  requireSlug,
  SEMGREP_API,
  semgrepHeaders,
} from "./finding.ts";

const STATES = ["ignored", "reviewing", "fixing", "reopened"] as const;
const REASONS = [
  "acceptable_risk",
  "false_positive",
  "no_time",
  "no_triage_reason",
  "duplicate",
] as const;
const MAX_NOTE = 3000;
const MAX_COMMENT_STATE = 500;

/** A non-2xx answer from Semgrep. The body is never read into the message. */
export class SemgrepHttpError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(
      status === 403 ? "Semgrep 403: the token needs Web API access" : `Semgrep ${String(status)}`,
    );
    this.name = "SemgrepHttpError";
    this.status = status;
  }
}

export const triageArgs = z.object({
  findingId: findingIdSchema,
  issue_type: z.enum(ISSUE_TYPES).default("sast"),
  state: z.enum(STATES),
  reason: z.enum(REASONS).optional(),
  note: z.string().min(1).max(MAX_NOTE).optional(),
});

type TriageArgs = z.infer<typeof triageArgs>;

/** A refusal for a combination Semgrep rejects, or `undefined`. Used before the prompt and in the handler. */
function triageRefusal(p: Pick<TriageArgs, "state" | "reason">): string | undefined {
  if (p.reason !== undefined && p.state !== "ignored") {
    return "reason is only allowed with state ignored";
  }
  return undefined;
}

interface TriageAnswer {
  readonly num_triaged: number;
  readonly triaged_issues: number[];
}

/** The triage POST was accepted, so a 2xx that cannot be read may still have changed the finding. */
const APPLIED = "Semgrep: malformed response (the change may have been applied)";

/** The 2xx body as `{ num_triaged, triaged_issues }`, or a "malformed response" that quotes nothing. */
function parseAnswer(text: string): TriageAnswer {
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch {
    throw new Error(APPLIED);
  }
  const body = root as { num_triaged?: unknown; triaged_issues?: unknown } | null;
  if (body === null || typeof body !== "object") throw new Error(APPLIED);
  const { num_triaged: count, triaged_issues: issues } = body;
  if (
    typeof count !== "number" ||
    !Number.isInteger(count) ||
    count < 0 ||
    !Array.isArray(issues) ||
    !issues.every((i) => typeof i === "number" && Number.isInteger(i))
  ) {
    throw new Error(APPLIED);
  }
  return { num_triaged: count, triaged_issues: issues };
}

/** `POST /deployments/{slug}/triage` through guardedFetch: https only, a redirect refused. */
async function postTriage(body: Record<string, unknown>): Promise<TriageAnswer> {
  const slug = requireSlug();
  const headers = { ...semgrepHeaders(), "Content-Type": "application/json" };
  const res = await guardedFetch(
    "Semgrep",
    `${SEMGREP_API}/deployments/${encodeURIComponent(slug)}/triage`,
    { method: "POST", headers, body: JSON.stringify(body) },
    { requireSecureBase: true },
  );
  if (!res.ok) {
    await res.body?.cancel();
    throw new SemgrepHttpError(res.status);
  }
  return parseAnswer(await res.text());
}

/**
 * One page of the findings list for the triage pre-state, through guardedFetch (https only, a
 * redirect refused). A non-2xx throws {@link SemgrepHttpError} with the body cancelled unread, and a
 * 2xx that is not JSON or not `{ findings: [...] }` is "malformed response": nothing from the vendor's
 * body can reach the audit record.
 */
async function guardedPage(path: string): Promise<unknown> {
  const res = await guardedFetch(
    "Semgrep",
    `${SEMGREP_API}${path}`,
    { headers: semgrepHeaders() },
    { requireSecureBase: true },
  );
  if (!res.ok) {
    await res.body?.cancel();
    throw new SemgrepHttpError(res.status);
  }
  let root: unknown;
  try {
    root = JSON.parse(await res.text());
  } catch {
    throw new Error("Semgrep: malformed response");
  }
  const findings = (root as { findings?: unknown } | null)?.findings;
  if (root === null || typeof root !== "object" || !Array.isArray(findings)) {
    throw new Error("Semgrep: malformed response");
  }
  return root;
}

export const TRIAGE_DESCRIPTION =
  "Triage one Semgrep finding (`POST /deployments/{slug}/triage`): set its state to ignored, reviewing, fixing or reopened. `reason` (acceptable_risk, false_positive, no_time, no_triage_reason, duplicate) is only allowed with `ignored`. `note` is at most 3000 characters. `issue_type` is sast (default) or sca. Semgrep triages every finding with the same fingerprint on other branches too. `reopened` undoes `ignored` but does not restore `untriaged`: the state before the call is recorded in the audit pre-state. Needs a token with Web API access.";

/**
 * The write tool, as pieces for `registerWriteTool` in tools.ts (the standalone launcher decides
 * eligibility by finding that call in tools.ts or server.ts). Outside the gateway the consent gate
 * wraps the handler; inside, it is the raw handler.
 */
export const triageConfig: WriteToolConfig<TriageArgs> = {
  mutates: "semgrep.finding.triage",
  recoverable: true,
  refuseBefore: triageRefusal,
  capturePreState: async (p) => {
    const f = await findFinding(p.findingId, p.issue_type, guardedPage);
    return {
      status: cappedString(f["status"]),
      triage_state: cappedString(f["triage_state"]),
      triage_reason: cappedString(f["triage_reason"]),
      triage_comment: cappedString(f["triage_comment"], MAX_COMMENT_STATE),
    };
  },
  scopeTargetOf: (p) => ({ kind: "finding", value: String(findingIdOf(p.findingId)) }),
};

export async function handleTriage(p: TriageArgs): Promise<McpListResult> {
  const refusal = triageRefusal(p);
  if (refusal !== undefined) throw new Error(`${refusal}; nothing was sent`);
  const answer = await postTriage({
    issue_type: p.issue_type,
    issue_ids: [findingIdOf(p.findingId)],
    new_triage_state: p.state,
    ...(p.reason === undefined ? {} : { new_triage_reason: p.reason }),
    ...(p.note === undefined ? {} : { new_note: p.note }),
  });
  if (answer.num_triaged === 0) {
    throw new Error("Semgrep triaged nothing (unknown id or issue_type)");
  }
  return jsonResult({
    ok: true,
    num_triaged: answer.num_triaged,
    triaged_issues: answer.triaged_issues,
  });
}
