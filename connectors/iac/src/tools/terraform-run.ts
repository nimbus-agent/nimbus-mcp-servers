/** Running terraform: init, plan, and the checks a saved plan passes before it is applied. */

import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmod, mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import { runCliCode } from "../../../../shared/run-cli-json.ts";
import {
  DESTROY_PLAN_NAME,
  PLAN_NAME,
  planDirBase,
  REFRESH_PLAN_NAME,
  resolvePlanFile,
  sha256Of,
} from "./terraform-plan-files.ts";
import { sweepOldPlans } from "./terraform-plan-sweep.ts";

/** `terraform show -json` output is returned whole, so it is bounded. */
export const PLAN_JSON_MAX_BYTES = 4 * 1024 * 1024;

/** Environment of every terraform child: automation mode, and never an interactive prompt. */
export function terraformEnv(): Record<string, string | undefined> {
  return { ...process.env, TF_IN_AUTOMATION: "1", TF_INPUT: "0" };
}

const PLAN_FILE_OF_MODE = {
  apply: PLAN_NAME,
  destroy: DESTROY_PLAN_NAME,
  "refresh-only": REFRESH_PLAN_NAME,
} as const;

const PLAN_FLAGS_OF_MODE = {
  apply: [],
  destroy: ["-destroy"],
  "refresh-only": ["-refresh-only"],
} as const;

/** `terraform plan` / `plan -destroy` / `plan -refresh-only`, saved under a fresh per-plan directory. */
export async function terraformPlan(
  workingDirectory: string,
  mode: "apply" | "destroy" | "refresh-only",
): Promise<ReturnType<typeof jsonResult>> {
  const base = await planDirBase();
  await sweepOldPlans();
  const planId = randomBytes(16).toString("hex");
  const planDir = join(base, planId);
  // Non-recursive: an existing directory of that name is an error, never silently reused.
  await mkdir(planDir, { mode: 0o700 });
  const planFile = join(planDir, PLAN_FILE_OF_MODE[mode]);
  try {
    const r = await runCliCode(
      [
        "terraform",
        `-chdir=${workingDirectory}`,
        "plan",
        ...PLAN_FLAGS_OF_MODE[mode],
        "-input=false",
        "-no-color",
        "-detailed-exitcode",
        "-lock-timeout=30s",
        `-out=${planFile}`,
      ],
      terraformEnv(),
    );
    // -detailed-exitcode: 0 = empty diff, 1 = error, 2 = changes present.
    // https://developer.hashicorp.com/terraform/cli/commands/plan
    if (r.code !== 0 && r.code !== 2) {
      throw new Error(`terraform exited ${String(r.code)}: ${r.stderr.slice(0, 500)}`);
    }
    try {
      await chmod(planFile, 0o600);
    } catch {
      // Best effort: Windows has no POSIX modes; the directory is already 0700 where it matters.
    }
    const planSha256 = sha256Of(await readFile(planFile));
    return jsonResult({ planId, planFile, planSha256, hasChanges: r.code === 2 });
  } catch (e) {
    await rm(planDir, { recursive: true, force: true });
    throw e;
  }
}

/**
 * `terraform init`, with nothing the caller chooses but the directory: no `-upgrade`,
 * `-reconfigure`, `-migrate-state` or `-backend-config`, so a lock file's pinned versions and the
 * configured backend stay as they are, and a backend change fails rather than migrating state.
 * https://developer.hashicorp.com/terraform/cli/commands/init
 */
export async function terraformInit(
  workingDirectory: string,
): Promise<ReturnType<typeof jsonResult>> {
  const r = await runCliCode(
    ["terraform", `-chdir=${workingDirectory}`, "init", "-input=false", "-no-color"],
    terraformEnv(),
  );
  if (r.code !== 0) {
    throw new Error(`terraform exited ${String(r.code)}: ${r.stderr.slice(0, 500)}`);
  }
  return jsonResult({ ok: true, status: "initialized" });
}

/**
 * Why a plan JSON is not a refresh-only plan, or `undefined`. A refresh-only plan may change the
 * state and the outputs, never infrastructure: every resource change must be a no-op (a data
 * source may be read). Anything else is refused, because the check is about what the file would
 * do, not what it is named.
 */
function refreshOnlyProblem(planJson: string): string | undefined {
  const doc: unknown = JSON.parse(planJson);
  const fields = typeof doc === "object" && doc !== null ? (doc as Record<string, unknown>) : {};
  // Two checks, in this order: provider actions, then every resource change.
  return providerActionsProblem(fields) ?? resourceChangesProblem(fields);
}

/**
 * Terraform 1.14 stores provider actions apart from resource changes, and applying the file runs
 * them: any `action_invocations` value that is not an empty list is refused, whatever else the
 * plan says.
 */
function providerActionsProblem(fields: Record<string, unknown>): string | undefined {
  const invocations = fields["action_invocations"];
  if (invocations !== undefined && (!Array.isArray(invocations) || invocations.length > 0)) {
    return "the plan runs provider actions, so it is not a refresh-only plan";
  }
  return undefined;
}

/** Every resource change must be a single `no-op`, or a single `read` of a data source. */
function resourceChangesProblem(fields: Record<string, unknown>): string | undefined {
  const changes = fields["resource_changes"];
  // Terraform omits the key when a plan has no resource changes at all.
  if (changes === undefined) return undefined;
  if (!Array.isArray(changes)) return "the plan's resource_changes is not a list";
  if (!changes.every(isRefreshOnlyChange)) {
    return "the plan changes infrastructure, so it is not a refresh-only plan";
  }
  return undefined;
}

/** True when one `resource_changes[]` entry's actions are exactly `["no-op"]`, or `["read"]` of a data source. */
function isRefreshOnlyChange(c: unknown): boolean {
  const row = typeof c === "object" && c !== null ? (c as Record<string, unknown>) : {};
  const change = row["change"];
  const actions =
    typeof change === "object" && change !== null
      ? (change as Record<string, unknown>)["actions"]
      : undefined;
  const only = Array.isArray(actions) && actions.length === 1 ? actions[0] : undefined;
  return only === "no-op" || (only === "read" && row["mode"] === "data");
}

/** `terraform apply <planFile>` after the file's hash is proven to be the approved one. */
export async function terraformApplyPlan(
  p: { workingDirectory: string; planFile: string; planSha256: string },
  name: string,
): Promise<ReturnType<typeof jsonResult>> {
  const planFile = await resolvePlanFile(p.planFile, [name]);
  // Read ONCE; the hash is of exactly these bytes.
  const actual = Buffer.from(sha256Of(await readFile(planFile)), "hex");
  const approved = Buffer.from(p.planSha256, "hex");
  if (actual.length !== approved.length || !timingSafeEqual(actual, approved)) {
    throw new Error("plan file does not match the approved hash");
  }
  if (name === REFRESH_PLAN_NAME) {
    // The file name says what the plan was made as; this proves what it does, so a plan file that
    // would change infrastructure can never be applied under the accept-drift tool.
    const shown = await runCliCode(
      ["terraform", `-chdir=${p.workingDirectory}`, "show", "-json", "-no-color", planFile],
      terraformEnv(),
    );
    if (shown.code !== 0) {
      throw new Error(`terraform exited ${String(shown.code)}: ${shown.stderr.slice(0, 500)}`);
    }
    if (Buffer.byteLength(shown.stdout, "utf8") > PLAN_JSON_MAX_BYTES) {
      throw new Error("plan JSON too large");
    }
    let problem: string | undefined;
    try {
      problem = refreshOnlyProblem(shown.stdout);
    } catch {
      problem = "terraform show -json did not print JSON";
    }
    if (problem !== undefined) throw new Error(problem);
  }
  // No -auto-approve and no -destroy: a saved plan applies as it was planned, and `apply <file>`
  // runs without a prompt. https://developer.hashicorp.com/terraform/cli/commands/apply
  const r = await runCliCode(
    ["terraform", `-chdir=${p.workingDirectory}`, "apply", "-input=false", "-no-color", planFile],
    terraformEnv(),
  );
  if (r.code !== 0) {
    throw new Error(`terraform exited ${String(r.code)}: ${r.stderr.slice(0, 500)}`);
  }
  // A plan carries secrets and is stale once applied. Best effort: a directory the gateway made
  // read-only makes this fail, which is ignored.
  try {
    await rm(planFile, { force: true });
  } catch {
    // ignored, see above
  }
  return jsonResult({ ok: true, status: "applied" });
}
