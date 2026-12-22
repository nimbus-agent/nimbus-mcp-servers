// Executing and discarding change sets.

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type CapturedTools,
  captureTools,
  type ScriptedReply,
  type SpawnStub,
  stubSpawnScript,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { iacTimeHooks, registerIacTools } from "../src/tools.ts";
import {
  arnOf,
  awsReply,
  COMPLETE,
  ENV_KEYS,
  goodName,
  newWorld,
  type Reply,
  realHooks,
  subs,
  TEMPLATE,
  type World,
} from "./iac-fixtures.ts";

let spawn: SpawnStub | undefined;
let planDir = "";
let scratchDir = "";
let workDir = "";
const savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  resetConnectorModeForTests();
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
  planDir = mkdtempSync(join(tmpdir(), "nimbus-iac-plans-"));
  scratchDir = mkdtempSync(join(tmpdir(), "nimbus-iac-scratch-"));
  workDir = mkdtempSync(join(tmpdir(), "nimbus-iac-work-"));
  process.env["NIMBUS_IAC_PLAN_DIR"] = planDir;
  process.env["NIMBUS_CONNECTOR_SCRATCH_DIR"] = scratchDir;
  // An empty PATH directory: whether aws is a batch file on this machine is not under test.
  process.env["PATH"] = workDir;
  // Time never really passes in a poll test.
  let clock = 0;
  iacTimeHooks.now = () => clock;
  iacTimeHooks.sleep = (ms) => {
    clock += ms;
    return Promise.resolve();
  };
});

afterEach(() => {
  spawn?.restore();
  spawn = undefined;
  iacTimeHooks.now = realHooks.now;
  iacTimeHooks.sleep = realHooks.sleep;
  for (const k of ENV_KEYS) {
    const v = savedEnv[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  for (const d of [planDir, scratchDir, workDir]) rmSync(d, { recursive: true, force: true });
  resetConnectorModeForTests();
});

function script(
  fn: (command: readonly string[], env: Record<string, string | undefined>) => ScriptedReply,
): SpawnStub {
  spawn?.restore();
  spawn = stubSpawnScript(fn);
  return spawn;
}

const aws = (w: World): SpawnStub => script(awsReply(w));

describe("iac cloudformation (gateway mode)", () => {
  let tools: CapturedTools;
  beforeEach(() => {
    setConnectorMode("gateway");
    tools = captureTools(registerIacTools);
  });

  describe("deploy", () => {
    const deploy = (over: Reply = {}): Promise<unknown> =>
      tools.callJson("iac_cloudformation_deploy", {
        stackName: "web",
        templateBody: TEMPLATE,
        changeSetId: arnOf(goodName()),
        ...over,
      });
    const reply = (over: Reply): Partial<World> => ({ csReplies: [{ ...COMPLETE, ...over }] });

    it("executes the change set only after every check, and says 'execution started'", async () => {
      const stub = aws(newWorld(reply({ StackId: "sid", Capabilities: ["CAPABILITY_IAM"] })));
      expect(await deploy({ capabilities: ["CAPABILITY_IAM"] })).toEqual({
        ok: true,
        status: "execution started",
        changeSetId: arnOf(goodName()),
        stackId: "sid",
      });
      expect(stub.calls.map((c) => c.command)).toEqual([
        [
          "aws",
          "cloudformation",
          "describe-change-set",
          "--change-set-name",
          arnOf(goodName()),
          "--output",
          "json",
        ],
        ["aws", "cloudformation", "execute-change-set", "--change-set-name", arnOf(goodName())],
      ]);
      expect(JSON.stringify(stub.calls)).not.toContain('CAPABILITY_IAM"]');
      expect(stub.calls.some((c) => c.command.includes("--capabilities"))).toBe(false);
    });

    it("treats an absent Capabilities as empty", async () => {
      aws(newWorld());
      expect(await deploy()).toMatchObject({ ok: true });
    });

    const refusals: [string, Reply, Partial<World>, string][] = [
      [
        "a name bound to another template",
        { changeSetId: arnOf(goodName('{"Resources":{"A":{}}}')) },
        {},
        "not made for this template",
      ],
      [
        "a name that is not this connector's",
        { changeSetId: arnOf("manual-change-set") },
        {},
        "not made for this template",
      ],
      ["a different stack", {}, reply({ StackName: "other" }), "different stack"],
      ["an OBSOLETE change set", {}, reply({ ExecutionStatus: "OBSOLETE" }), "OBSOLETE"],
      [
        "an EXECUTE_COMPLETE change set",
        {},
        reply({ ExecutionStatus: "EXECUTE_COMPLETE" }),
        "EXECUTE_COMPLETE",
      ],
      [
        "an EXECUTE_IN_PROGRESS change set",
        {},
        reply({ ExecutionStatus: "EXECUTE_IN_PROGRESS" }),
        "EXECUTE_IN_PROGRESS",
      ],
      ["a FAILED change set", {}, reply({ Status: "FAILED" }), "not CREATE_COMPLETE"],
      [
        "capabilities the change set lacks",
        { capabilities: ["CAPABILITY_IAM"] },
        {},
        "capabilities do not match",
      ],
      [
        "a change set with more capabilities than approved",
        {},
        reply({ Capabilities: ["CAPABILITY_IAM"] }),
        "capabilities do not match",
      ],
      [
        "a repeated capability",
        { capabilities: ["CAPABILITY_IAM", "CAPABILITY_IAM"] },
        {},
        "must not repeat",
      ],
    ];
    for (const [label, args, over, message] of refusals) {
      it(`does not execute ${label}`, async () => {
        const stub = aws(newWorld(over));
        await expect(deploy(args)).rejects.toThrow(message);
        expect(subs(stub)).not.toContain("execute-change-set");
      });
    }

    it("refuses a template over 51,200 bytes with no spawn", async () => {
      const stub = aws(newWorld());
      await expect(deploy({ templateBody: "é".repeat(25_601) })).rejects.toThrow(
        "51200 bytes as UTF-8",
      );
      expect(stub.calls).toEqual([]);
    });

    it("refuses a malformed change set id at the schema", async () => {
      const stub = aws(newWorld());
      for (const changeSetId of [
        "file:///etc/hosts",
        "-x",
        "nimbus-name",
        "arn:aws:cloudformation:us-east-1:1:changeSet/a/b",
      ]) {
        await expect(deploy({ changeSetId })).rejects.toThrow();
      }
      expect(stub.calls).toEqual([]);
    });
  });

  describe("discard", () => {
    const discard = (over: Reply = {}): Promise<unknown> =>
      tools.callJson("iac_cloudformation_changeset_discard", {
        stackName: "web",
        changeSetId: arnOf(goodName()),
        ...over,
      });

    it("deletes the change set and the empty shell", async () => {
      const stub = aws(newWorld({ stackStatus: "REVIEW_IN_PROGRESS" }));
      expect(await discard()).toEqual({ ok: true, changeSetDeleted: true, stackDeleted: true });
      expect(subs(stub)).toEqual([
        "describe-change-set",
        "delete-change-set",
        "describe-stacks",
        "list-change-sets",
        "delete-stack",
      ]);
    });

    it("does not touch the stack at all when the change set is not found", async () => {
      const stub = aws(
        newWorld({ describeChangeSetMissing: true, stackStatus: "REVIEW_IN_PROGRESS" }),
      );
      expect(await discard()).toEqual({ ok: true, changeSetDeleted: false, stackDeleted: false });
      expect(subs(stub)).toEqual(["describe-change-set"]);
    });

    it("skips the delete for a change set that is already gone", async () => {
      const stub = aws(newWorld({ describeChangeSetMissing: true }));
      expect(await discard()).toEqual({ ok: true, changeSetDeleted: false, stackDeleted: false });
      expect(subs(stub)).not.toContain("delete-change-set");
    });

    it("refuses a change set of another stack, and a name that is not this connector's", async () => {
      const stub = aws(newWorld({ csReplies: [{ ...COMPLETE, StackName: "other" }] }));
      await expect(discard()).rejects.toThrow("different stack");
      expect(subs(stub)).not.toContain("delete-change-set");
      const stub2 = aws(newWorld());
      await expect(discard({ changeSetId: arnOf("manual") })).rejects.toThrow("nimbus-");
      // A `nimbus-` prefix alone is not this connector's name shape: a person's own change set
      // named that way must be refused too, before any aws call.
      await expect(discard({ changeSetId: arnOf("nimbus-prod-hotfix") })).rejects.toThrow(
        "nimbus-<template sha256>",
      );
      expect(stub2.calls).toEqual([]);
    });
  });
});
