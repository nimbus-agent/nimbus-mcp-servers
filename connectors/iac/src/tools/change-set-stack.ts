/** A stack's state, and removing a change set with the empty stack it leaves. */

import { runCliCode } from "../../../../shared/run-cli-json.ts";
import { awsEnv, awsOk, parseObject, str } from "./aws-cli.ts";

type StackState =
  | { exists: false }
  | { exists: true; status: string; statusReason?: string; lastUpdatedTime?: string };

export async function describeStack(stackName: string): Promise<StackState> {
  const r = await runCliCode(
    ["aws", "cloudformation", "describe-stacks", "--stack-name", stackName, "--output", "json"],
    awsEnv(),
  );
  if (r.code !== 0) {
    // A missing stack is an ordinary answer (a first deploy), reported on stderr as
    // "Stack with id X does not exist".
    if (/does not exist/.test(r.stderr)) return { exists: false };
    throw new Error(`aws exited ${String(r.code)}: ${r.stderr.slice(0, 500)}`);
  }
  const stacks = parseObject(r.stdout, "describe-stacks")["Stacks"];
  const first: unknown = Array.isArray(stacks) ? stacks[0] : undefined;
  if (typeof first !== "object" || first === null) return { exists: false };
  const s = first as Record<string, unknown>;
  const status = str(s["StackStatus"]);
  if (status === undefined) throw new Error("unexpected reply from aws describe-stacks");
  const out: StackState = { exists: true, status };
  const reason = str(s["StackStatusReason"]);
  if (reason !== undefined) out.statusReason = reason;
  const updated = str(s["LastUpdatedTime"]) ?? str(s["CreationTime"]);
  if (updated !== undefined) out.lastUpdatedTime = updated;
  return out;
}

/**
 * Remove a change set, and the empty stack shell a CREATE-type change set leaves behind.
 *
 * A first-time deploy's change set puts the stack in REVIEW_IN_PROGRESS, a shell with no resources
 * that lingers. It is deleted only when it is in that status AND holds no change set at all; a
 * stack in any other status is never deleted here.
 * https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/using-cfn-updating-stacks-changesets.html
 */
export async function cleanupChangeSet(
  stackName: string,
  changeSet: string,
  skipChangeSetDelete: boolean,
): Promise<{ changeSetDeleted: boolean; stackDeleted: boolean }> {
  if (!skipChangeSetDelete) {
    await awsOk(["cloudformation", "delete-change-set", "--change-set-name", changeSet]);
  }
  let stackDeleted = false;
  const stack = await describeStack(stackName);
  if (stack.exists && stack.status === "REVIEW_IN_PROGRESS") {
    const listed = await awsOk([
      "cloudformation",
      "list-change-sets",
      "--stack-name",
      stackName,
      "--output",
      "json",
    ]);
    const summaries = parseObject(listed, "list-change-sets")["Summaries"];
    if (!Array.isArray(summaries) || summaries.length === 0) {
      await awsOk(["cloudformation", "delete-stack", "--stack-name", stackName]);
      stackDeleted = true;
    }
  }
  return { changeSetDeleted: !skipChangeSetDelete, stackDeleted };
}
