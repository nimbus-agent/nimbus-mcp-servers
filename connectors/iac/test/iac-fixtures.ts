// Fixtures shared by the IaC tool tests.

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ScriptedReply, SpawnStub } from "../../../scripts/connector-tool-harness.ts";
import { iacTimeHooks } from "../src/tools.ts";

export const sha = (s: string | Uint8Array): string => createHash("sha256").update(s).digest("hex");
export const ENV_KEYS = ["NIMBUS_IAC_PLAN_DIR", "NIMBUS_CONNECTOR_SCRATCH_DIR", "PATH"] as const;
export const realHooks = { ...iacTimeHooks };

// ---------------------------------------------------------------------------
// CloudFormation

export const ACCOUNT = "123456789012";
export const UUID = "11111111-2222-3333-4444-555555555555";
export const arnOf = (name: string): string =>
  `arn:aws:cloudformation:us-east-1:${ACCOUNT}:changeSet/${name}/${UUID}`;
export const TEMPLATE = '{"Resources":{}}';
export const goodName = (tpl = TEMPLATE): string => `nimbus-${sha(tpl)}-0123456789ab`;

export type Reply = Record<string, unknown>;

/** Mutable state of a fake CloudFormation. */
export type World = {
  /** undefined = the stack does not exist. */
  stackStatus?: string;
  /** describe-change-set answers, in order; the last repeats. */
  csReplies: Reply[];
  /** answers keyed by `--next-token`. */
  pages: Record<string, Reply>;
  summaries: unknown[];
  describeChangeSetMissing?: boolean;
  /** `create-change-set` succeeds but answers with no `Id`. */
  createWithoutId?: boolean;
  templatesSeen: string[];
};

export const COMPLETE: Reply = {
  Status: "CREATE_COMPLETE",
  ExecutionStatus: "AVAILABLE",
  StackName: "web",
  Changes: [],
};

export function newWorld(over: Partial<World> = {}): World {
  return { csReplies: [COMPLETE], pages: {}, summaries: [], templatesSeen: [], ...over };
}

export const subs = (stub: SpawnStub): string[] => stub.calls.map((c) => c.command[2] ?? "");

export const rowOf = (id: string, extra: Reply = {}): Reply => ({
  ResourceChange: { Action: "Add", LogicalResourceId: id, ResourceType: "T", ...extra },
});

/** What the fake `aws` answers each command with, for one world. */
export function awsReply(w: World): (command: readonly string[]) => ScriptedReply {
  let polls = 0;
  return (cmd) => {
    const flag = (f: string): string | undefined => flagValue(cmd, f);
    switch (cmd[2]) {
      case "describe-stacks":
        return w.stackStatus === undefined
          ? { exitCode: 254, stderr: `Stack with id ${flag("--stack-name")} does not exist` }
          : {
              stdout: JSON.stringify({
                Stacks: [{ StackStatus: w.stackStatus, LastUpdatedTime: "2026-01-01T00:00:00Z" }],
              }),
            };
      case "create-change-set": {
        const tb = flag("--template-body") ?? "";
        w.templatesSeen.push(readFileSync(tb.replace("file://", ""), "utf8"));
        if (w.createWithoutId === true) return { stdout: "{}" };
        return {
          stdout: JSON.stringify({
            Id: arnOf(flag("--change-set-name") ?? ""),
            StackId: `arn:aws:cloudformation:us-east-1:${ACCOUNT}:stack/web/${UUID}`,
          }),
        };
      }
      case "describe-change-set": {
        if (w.describeChangeSetMissing === true) {
          return { exitCode: 254, stderr: "ChangeSetNotFound: not found" };
        }
        const tok = flag("--next-token");
        if (tok !== undefined) return { stdout: JSON.stringify(w.pages[tok] ?? {}) };
        const reply = w.csReplies[Math.min(polls, w.csReplies.length - 1)];
        polls += 1;
        return { stdout: JSON.stringify(reply) };
      }
      case "list-change-sets":
        return { stdout: JSON.stringify({ Summaries: w.summaries }) };
      default:
        return { stdout: "" };
    }
  };
}

// ---------------------------------------------------------------------------
// Terraform

/** A terraform fake: `plan` writes the file `-out=` names and exits with `planExit`. */
export function terraformReply(
  planExit: number,
  planBytes = "PLAN-BYTES",
): (command: readonly string[]) => ScriptedReply {
  return (cmd) => {
    const out = cmd.find((a) => a.startsWith("-out="));
    if (out !== undefined) writeFileSync(out.slice("-out=".length), planBytes);
    if (cmd.includes("plan")) {
      return { exitCode: planExit, stderr: planExit === 1 ? "Error: boom" : "" };
    }
    if (cmd.includes("show")) return { stdout: '{"format_version":"1.2"}' };
    return { stdout: "" };
  };
}

/** A plan file of known bytes, as a prepare would have left it. */
export function savePlanIn(
  planDir: string,
  bytes: string,
  name: string,
): { file: string; hash: string } {
  const dir = join(planDir, "p1");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, name);
  writeFileSync(file, bytes);
  return { file, hash: sha(bytes) };
}

/** The argument after `flag` in a recorded command, if the command has it. */
export const flagValue = (cmd: readonly string[], flag: string): string | undefined =>
  cmd.includes(flag) ? cmd[cmd.indexOf(flag) + 1] : undefined;
