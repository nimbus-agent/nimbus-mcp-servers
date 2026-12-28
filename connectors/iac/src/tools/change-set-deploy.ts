/** Creating the change set a deploy is bound to, and executing it. */

import { randomBytes } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { strings } from "../../../../shared/json-reply.ts";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import { scratchDirBase, withScratchDir } from "../../../../shared/private-scratch.ts";
import { runCliCode } from "../../../../shared/run-cli-json.ts";
import { awsEnv, awsOk, parseObject, str } from "./aws-cli.ts";
import { CHANGESET_REPLY_MAX_BYTES, collectChanges } from "./change-set-changes.ts";
import { cleanupChangeSet, describeStack } from "./change-set-stack.ts";
import { capabilitiesProblem, changeSetNameOf, templateProblem } from "./cloudformation-inputs.ts";
import { sha256Of } from "./terraform-plan-files.ts";

/** Longest the change set is polled for, and how often. */
const CHANGESET_POLL_DEADLINE_MS = 120_000;

const CHANGESET_POLL_INTERVAL_MS = 2000;

/**
 * Time seams for the change-set poll, exported so a test never waits two real seconds per poll.
 * Production never replaces them.
 */
export const iacTimeHooks: {
  sleep: (ms: number) => Promise<void>;
  now: () => number;
} = {
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now: () => Date.now(),
};

function setEqual(a: readonly string[], b: readonly string[]): boolean {
  return new Set(a).size === a.length && a.length === b.length && a.every((x) => b.includes(x));
}

/** The name every change set of this connector carries: bound to the exact template it is for. */
function changeSetNameFor(templateSha256: string): string {
  return `nimbus-${templateSha256}-${randomBytes(6).toString("hex")}`;
}

/** Sync refusals shared by the execute handler and `refuseBefore`. */
export function deployProblem(p: {
  templateBody: string;
  capabilities?: readonly string[] | undefined;
  changeSetId: string;
}): string | undefined {
  const t = templateProblem(p.templateBody) ?? capabilitiesProblem(p.capabilities);
  if (t !== undefined) return t;
  const expected = new RegExp(`^nimbus-${sha256Of(p.templateBody)}-[0-9a-f]{12}$`);
  if (!expected.test(changeSetNameOf(p.changeSetId))) {
    return "the change set was not made for this template";
  }
  return undefined;
}

/** Poll the change set until it is CREATE_COMPLETE; returns that reply. Throws otherwise. */
async function awaitChangeSet(
  describe: (nextToken?: string) => Promise<string>,
): Promise<Record<string, unknown>> {
  const deadline = iacTimeHooks.now() + CHANGESET_POLL_DEADLINE_MS;
  for (;;) {
    const d = parseObject(await describe(), "describe-change-set");
    const status = str(d["Status"]);
    if (status === "CREATE_COMPLETE") return d;
    if (status !== "CREATE_PENDING" && status !== "CREATE_IN_PROGRESS") {
      // FAILED (a template with no changes lands here too: its StatusReason says so) or any
      // other terminal status.
      // Capped like every stderr echo here: the reason is AWS's text and may quote the template.
      throw new Error(
        `change set ${status ?? "unknown"}: ${(str(d["StatusReason"]) ?? "no reason given").slice(0, 500)}`,
      );
    }
    if (iacTimeHooks.now() >= deadline) {
      throw new Error("change set was not ready within 120 seconds");
    }
    await iacTimeHooks.sleep(CHANGESET_POLL_INTERVAL_MS); // NOSONAR S9382: a poll; each wait follows the previous status read.
  }
}

export async function changeSetCreate(p: {
  stackName: string;
  templateBody: string;
  capabilities?: readonly string[] | undefined;
}): Promise<ReturnType<typeof jsonResult>> {
  const bad = templateProblem(p.templateBody) ?? capabilitiesProblem(p.capabilities);
  if (bad !== undefined) throw new Error(bad);
  const capabilities = p.capabilities ?? [];
  const templateSha256 = sha256Of(p.templateBody);
  // Refuse a missing scratch grant (Windows under the gateway) before the first aws call, as the
  // kubernetes plan does: the template file is written under it below.
  scratchDirBase();

  const stack = await describeStack(p.stackName);
  // REVIEW_IN_PROGRESS: a shell left by an earlier CREATE change set, which only a CREATE change
  // set may be added to. DELETE_COMPLETE: a deleted stack can be created again under its name.
  const changeSetType =
    !stack.exists || stack.status === "REVIEW_IN_PROGRESS" || stack.status === "DELETE_COMPLETE"
      ? "CREATE"
      : "UPDATE";
  const name = changeSetNameFor(templateSha256);

  return withScratchDir("nimbus-cfn-", async (dir) => {
    const templatePath = join(dir, "template");
    await writeFile(templatePath, p.templateBody, { encoding: "utf8", mode: 0o600, flag: "wx" });
    const created = parseObject(
      await awsOk([
        "cloudformation",
        "create-change-set",
        "--stack-name",
        p.stackName,
        "--change-set-name",
        name,
        "--change-set-type",
        changeSetType,
        "--template-body",
        `file://${templatePath}`,
        ...(capabilities.length > 0 ? ["--capabilities", ...capabilities] : []),
        "--output",
        "json",
      ]),
      "create-change-set",
    );
    const changeSetId = str(created["Id"]);
    if (changeSetId === undefined) {
      // The call succeeded, so a change set (and, for CREATE, a REVIEW_IN_PROGRESS stack) may
      // exist: delete it by name, best effort, rather than leave it behind with no Id to report.
      await runCliCode(
        [
          "aws",
          "cloudformation",
          "delete-change-set",
          "--change-set-name",
          name,
          "--stack-name",
          p.stackName,
        ],
        awsEnv(),
      );
      throw new Error("unexpected reply from aws create-change-set");
    }
    const stackId = str(created["StackId"]) ?? "";

    const describe = (nextToken?: string): Promise<string> =>
      awsOk([
        "cloudformation",
        "describe-change-set",
        "--change-set-name",
        changeSetId,
        ...(nextToken === undefined ? [] : ["--next-token", nextToken]),
        "--output",
        "json",
      ]);

    try {
      const changes = await collectChanges(await awaitChangeSet(describe), describe);
      const reply = {
        changeSetId,
        changeSetName: name,
        stackId,
        stackName: p.stackName,
        changeSetType,
        templateSha256,
        capabilities,
        changes,
      };
      if (Buffer.byteLength(JSON.stringify(reply), "utf8") > CHANGESET_REPLY_MAX_BYTES) {
        throw new Error("change set too large");
      }
      return jsonResult(reply);
    } catch (e) {
      try {
        await cleanupChangeSet(p.stackName, changeSetId, false);
      } catch {
        // Best effort: the failure being reported is the original one.
      }
      throw e;
    }
  });
}

export async function changeSetExecute(p: {
  stackName: string;
  templateBody: string;
  capabilities?: readonly string[] | undefined;
  changeSetId: string;
}): Promise<ReturnType<typeof jsonResult>> {
  const bad = deployProblem(p);
  if (bad !== undefined) throw new Error(bad);
  const d = parseObject(
    await awsOk([
      "cloudformation",
      "describe-change-set",
      "--change-set-name",
      p.changeSetId,
      "--output",
      "json",
    ]),
    "describe-change-set",
  );
  if (str(d["Status"]) !== "CREATE_COMPLETE") {
    throw new Error(`change set is ${str(d["Status"]) ?? "unknown"}, not CREATE_COMPLETE`);
  }
  if (str(d["ExecutionStatus"]) !== "AVAILABLE") {
    throw new Error(`change set cannot be executed: ${str(d["ExecutionStatus"]) ?? "unknown"}`);
  }
  if (str(d["StackName"]) !== p.stackName) {
    throw new Error("change set belongs to a different stack");
  }
  if (!setEqual(strings(d["Capabilities"]), p.capabilities ?? [])) {
    throw new Error("change set capabilities do not match the approved capabilities");
  }
  await awsOk(["cloudformation", "execute-change-set", "--change-set-name", p.changeSetId]);
  return jsonResult({
    ok: true,
    status: "execution started",
    changeSetId: p.changeSetId,
    stackId: str(d["StackId"]) ?? "",
  });
}
