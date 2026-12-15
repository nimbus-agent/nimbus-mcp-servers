/**
 * status — `gitguardian_incident_set_status`, the one write tool of this connector.
 *
 * GitGuardian has a separate endpoint for each outcome: `/resolve` and `/ignore` take a required
 * field, `/reopen` takes no body. The tool maps one `status` argument onto them and refuses, twice
 * (in `refuseBefore`, so standalone refuses before the prompt, and in the handler, so gateway mode
 * refuses with no request), the combinations GitGuardian would answer with a 400.
 */

import { z } from "zod";
import type { WriteToolConfig } from "../../../shared/consent-kit.ts";
import { mcpJsonResult as jsonResult, type McpListResult } from "../../../shared/mcp-tool-kit.ts";
import { baseRefusal, GitguardianHttpError, getObject, postObject } from "./client.ts";
import { shapeIncident } from "./shape.ts";

const MAX_NOTE = 10_000;
const MAX_STATE = 64;
const INCIDENTS = "/incidents/secrets";

export const IGNORE_REASONS = ["test_credential", "false_positive", "low_risk", "invalid"] as const;

export const setStatusArgs = z.object({
  id: z.number().int().positive(),
  status: z.enum(["RESOLVED", "IGNORED", "TRIGGERED", "ASSIGNED"]),
  secret_revoked: z.boolean().optional(),
  ignore_reason: z.enum(IGNORE_REASONS).optional(),
  note: z.string().min(1).max(MAX_NOTE).optional(),
});

type SetStatusArgs = z.infer<typeof setStatusArgs>;

export const SET_STATUS_DESCRIPTION =
  'Change the status of one GitGuardian secret incident. RESOLVED needs `secret_revoked` (true or false) and IGNORED needs `ignore_reason` (test_credential, false_positive, low_risk or invalid); each is refused with any other status. TRIGGERED and ASSIGNED both mean reopen (un-resolve or un-ignore), so a captured open status can be passed straight back; the reopened incident lands in TRIGGERED or ASSIGNED as GitGuardian decides, which may differ from the state before (the exact prior status, secret_revoked, ignore_reason and assignee_id are recorded in the audit pre-state). Optional `note` (1 to 10000 characters) is posted to the incident after the status change; a note that fails never undoes the change and is reported in `note` as "failed: <status>" or "failed: request". Returns { ok, incident, note } where note is "none", "added" or a failure. Reading incidents keeps working with a read-only key (incidents:read); this write needs the incidents:write scope.';

/** A refusal for a combination GitGuardian rejects (or an unusable base), or `undefined`. */
function statusRefusal(p: Pick<SetStatusArgs, "status" | "secret_revoked" | "ignore_reason">) {
  const base = baseRefusal();
  if (base !== undefined) return base;
  if (p.status === "RESOLVED" && p.secret_revoked === undefined) {
    return "secret_revoked is required with status RESOLVED";
  }
  if (p.status !== "RESOLVED" && p.secret_revoked !== undefined) {
    return "secret_revoked is only allowed with status RESOLVED";
  }
  if (p.status === "IGNORED" && p.ignore_reason === undefined) {
    return "ignore_reason is required with status IGNORED";
  }
  if (p.status !== "IGNORED" && p.ignore_reason !== undefined) {
    return "ignore_reason is only allowed with status IGNORED";
  }
  return undefined;
}

/** A string capped at 64 characters, or null: the audit pre-state never holds another type. */
function capped(v: unknown): string | null {
  return typeof v === "string" ? v.slice(0, MAX_STATE) : null;
}

export const setStatusConfig: WriteToolConfig<SetStatusArgs> = {
  mutates: "gitguardian.incident.set_status",
  recoverable: true,
  refuseBefore: statusRefusal,
  // The raw object, not shapeIncident: the shaped incident drops assignee_id.
  capturePreState: async (p) => {
    const raw = await getObject(
      `${INCIDENTS}/${String(p.id)}`,
      new URLSearchParams({ with_occurrences: "0" }),
      { 403: "the API key needs the incidents:read and incidents:write scopes" },
    );
    const assignee = raw["assignee_id"];
    return {
      status: capped(raw["status"]),
      secret_revoked: typeof raw["secret_revoked"] === "boolean" ? raw["secret_revoked"] : null,
      ignore_reason: capped(raw["ignore_reason"]),
      ...(typeof assignee === "number" && Number.isInteger(assignee)
        ? { assignee_id: assignee }
        : {}),
    };
  },
  scopeTargetOf: (p) => ({ kind: "incident", value: String(p.id) }),
};

/** The endpoint and JSON body for a status; `null` is a reopen, which sends neither a body nor a Content-Type. */
function request(p: SetStatusArgs): { action: string; body: Record<string, unknown> | null } {
  if (p.status === "RESOLVED")
    return { action: "resolve", body: { secret_revoked: p.secret_revoked } };
  if (p.status === "IGNORED") return { action: "ignore", body: { ignore_reason: p.ignore_reason } };
  return { action: "reopen", body: null };
}

/** `"added"` or why the note was not: the status for an HTTP error, otherwise "request". */
async function postNote(id: number, comment: string): Promise<string> {
  try {
    await postObject(`${INCIDENTS}/${String(id)}/notes`, { comment });
    return "added";
  } catch (err) {
    return err instanceof GitguardianHttpError
      ? `failed: ${String(err.status)}`
      : "failed: request";
  }
}

export async function handleSetStatus(p: SetStatusArgs): Promise<McpListResult> {
  const refusal = statusRefusal(p);
  if (refusal !== undefined) throw new Error(`${refusal}; nothing was sent`);
  const { action, body } = request(p);
  const incident = shapeIncident(
    await postObject(`${INCIDENTS}/${String(p.id)}/${action}`, body, { applied: true }),
  );
  // The status change has happened; whatever becomes of the note, it is reported, never thrown.
  const note = p.note === undefined ? "none" : await postNote(p.id, p.note);
  return jsonResult({ ok: true, incident, note });
}
