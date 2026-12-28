/** What a saved plan would do, in the few lines a person needs before approving it. */

import { readFile } from "node:fs/promises";
import { listOrEmpty } from "../../../../shared/json-reply.ts";
import { runCliCode } from "../../../../shared/run-cli-json.ts";
import { resolvePlanFile, sha256Of } from "./terraform-plan-files.ts";
import { PLAN_JSON_MAX_BYTES, terraformEnv } from "./terraform-run.ts";

/** Resource addresses named in one prompt; the rest are counted. */
const MAX_NAMED = 50;

type Fields = Record<string, unknown>;

function fieldsOf(v: unknown): Fields {
  return typeof v === "object" && v !== null ? (v as Fields) : {};
}

/** A replacement is a delete and a create, in either order; anything unknown is named as it is. */
function kindOf(actions: readonly unknown[]): string {
  if (actions.includes("delete") && actions.includes("create")) return "replace";
  return actions.map(String).join("+");
}

/** Counts per action, and the address of everything destroyed. Never an attribute value. */
export function summarizePlan(planJson: string): Fields {
  const doc = fieldsOf(JSON.parse(planJson));
  const counts: Record<string, number> = { create: 0, update: 0, replace: 0, delete: 0 };
  const destroyed: string[] = [];
  for (const entry of listOrEmpty(doc["resource_changes"])) {
    const fields = fieldsOf(entry);
    const kind = kindOf(listOrEmpty(fieldsOf(fields["change"])["actions"]));
    if (kind === "no-op" || kind === "read") continue;
    counts[kind] = (counts[kind] ?? 0) + 1;
    if (kind === "delete" || kind === "replace") destroyed.push(String(fields["address"]));
  }
  const more = destroyed.length - MAX_NAMED;
  const actions = listOrEmpty(doc["action_invocations"]).length;
  const drift = listOrEmpty(doc["resource_drift"]).length;
  return {
    changes: counts,
    destroys: [...destroyed.slice(0, MAX_NAMED), ...(more > 0 ? [`and ${String(more)} more`] : [])],
    ...(actions > 0 ? { providerActions: actions } : {}),
    ...(drift > 0 ? { changedOutsideTerraform: drift } : {}),
  };
}

/**
 * The summary for the approval prompt. A plan that is not the one named by its hash throws: a
 * person must never approve one plan while reading about another. A summary that cannot be made
 * says so instead, since the plan itself can still be applied.
 */
export async function planSummaryForPrompt(
  p: { workingDirectory: string; planFile: string; planSha256: string },
  name: string,
): Promise<Fields> {
  const planFile = await resolvePlanFile(p.planFile, [name]);
  if (sha256Of(await readFile(planFile)) !== p.planSha256) {
    throw new Error("plan file does not match the approved hash");
  }
  const unavailable = (why: string): Fields => ({ plan: `summary not available: ${why}` });
  let shown: Awaited<ReturnType<typeof runCliCode>>;
  try {
    shown = await runCliCode(
      ["terraform", `-chdir=${p.workingDirectory}`, "show", "-json", "-no-color", planFile],
      terraformEnv(),
    );
  } catch {
    return unavailable("terraform show could not be run");
  }
  if (shown.code !== 0) return unavailable(`terraform show exited ${String(shown.code)}`);
  if (Buffer.byteLength(shown.stdout, "utf8") > PLAN_JSON_MAX_BYTES) {
    return unavailable("the plan is too large");
  }
  try {
    return { plan: summarizePlan(shown.stdout) };
  } catch {
    return unavailable("terraform show did not print JSON");
  }
}
