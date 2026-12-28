import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import * as fsPromises from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type CapturedTools,
  captureStandaloneTools,
  captureTools,
  type ScriptedReply,
  type SpawnStub,
  stubSpawnScript,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { iacTimeHooks, registerIacTools } from "../src/tools.ts";
import { flagValue, savePlanIn, sha, subs } from "./iac-fixtures.ts";

// Failure and edge paths the main suite (`tools.test.ts`) leaves out: an oversize plan file, a
// refresh-only plan whose rows are not objects, aws answers that are not the JSON object the
// connector expects, a failed cleanup behind a failed change set, and the pre-state a discard or
// a deploy records when its subject does not exist.

const ACCOUNT = "123456789012";
const UUID = "11111111-2222-3333-4444-555555555555";
const arnOf = (name: string): string =>
  `arn:aws:cloudformation:us-east-1:${ACCOUNT}:changeSet/${name}/${UUID}`;
const TEMPLATE = '{"Resources":{}}';
const goodName = `nimbus-${sha(TEMPLATE)}-0123456789ab`;
const STACK_ARN = `arn:aws:cloudformation:us-east-1:${ACCOUNT}:stack/web/${UUID}`;

let spawn: SpawnStub | undefined;
let planDir = "";
let scratchDir = "";
let workDir = "";
const savedEnv: Record<string, string | undefined> = {};
const ENV_KEYS = ["NIMBUS_IAC_PLAN_DIR", "NIMBUS_CONNECTOR_SCRATCH_DIR", "PATH"] as const;
const realHooks = { ...iacTimeHooks };

beforeEach(() => {
  resetConnectorModeForTests();
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
  planDir = mkdtempSync(join(tmpdir(), "nimbus-iac-err-plans-"));
  scratchDir = mkdtempSync(join(tmpdir(), "nimbus-iac-err-scratch-"));
  workDir = mkdtempSync(join(tmpdir(), "nimbus-iac-err-work-"));
  process.env["NIMBUS_IAC_PLAN_DIR"] = planDir;
  process.env["NIMBUS_CONNECTOR_SCRATCH_DIR"] = scratchDir;
  process.env["PATH"] = workDir;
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

const savedPlan = (bytes = "APPROVED-PLAN", name = "plan.tfplan") =>
  savePlanIn(planDir, bytes, name);

describe("iac plan files", () => {
  let tools: CapturedTools;
  beforeEach(() => {
    setConnectorMode("gateway");
    tools = captureTools(registerIacTools);
  });

  it("refuses a plan file over 64 MiB before hashing or spawning", async () => {
    const stub = script(() => ({ stdout: "" }));
    const { file, hash } = savedPlan("x", "plan.tfplan");
    truncateSync(file, 64 * 1024 * 1024 + 1);
    await expect(
      tools.call("iac_terraform_apply", {
        workingDirectory: "w",
        planFile: file,
        planSha256: hash,
      }),
    ).rejects.toThrow("planFile is too large");
    expect(stub.calls).toEqual([]);
  });

  it("takes a plan file of exactly 64 MiB past the size check (it then fails the hash, not the size)", async () => {
    const stub = script(() => ({ stdout: "" }));
    const { file, hash } = savedPlan("x", "plan.tfplan");
    truncateSync(file, 64 * 1024 * 1024);
    await expect(
      tools.call("iac_terraform_apply", {
        workingDirectory: "w",
        planFile: file,
        planSha256: hash,
      }),
    ).rejects.toThrow("plan file does not match the approved hash");
    expect(stub.calls).toEqual([]);
  });

  for (const [why, plan] of [
    ["a row that is not an object", { resource_changes: ["x"] }],
    ["a row with no change", { resource_changes: [{ mode: "managed" }] }],
    ["a row whose change is null", { resource_changes: [{ change: null }] }],
  ] as const) {
    it(`a refresh-only plan holding ${why} is not applied`, async () => {
      const { file, hash } = savedPlan("R", "refresh.tfplan");
      const stub = script((cmd) =>
        cmd.includes("show") ? { stdout: JSON.stringify(plan) } : { stdout: "" },
      );
      await expect(
        tools.call("iac_terraform_apply_refresh_only", {
          workingDirectory: "w",
          planFile: file,
          planSha256: hash,
        }),
      ).rejects.toThrow("the plan changes infrastructure, so it is not a refresh-only plan");
      expect(stub.calls.map((c) => c.command[2])).toEqual(["show"]);
    });
  }
});

/** A CloudFormation fake whose describe-change-set answer is chosen per test. */
function awsWith(over: {
  describeChangeSet?: ScriptedReply;
  describeStacks?: ScriptedReply;
  deleteChangeSet?: ScriptedReply;
}): SpawnStub {
  return script((cmd) => {
    const flag = (f: string): string | undefined => flagValue(cmd, f);
    switch (cmd[2]) {
      case "describe-stacks":
        return (
          over.describeStacks ?? {
            exitCode: 254,
            stderr: `Stack with id ${flag("--stack-name")} does not exist`,
          }
        );
      case "create-change-set":
        return {
          stdout: JSON.stringify({
            Id: arnOf(flag("--change-set-name") ?? ""),
            StackId: STACK_ARN,
          }),
        };
      case "describe-change-set":
        return over.describeChangeSet ?? { stdout: "{}" };
      case "delete-change-set":
        return over.deleteChangeSet ?? { stdout: "" };
      default:
        return { stdout: "" };
    }
  });
}

describe("iac aws replies that are not what the connector expects", () => {
  let tools: CapturedTools;
  beforeEach(() => {
    setConnectorMode("gateway");
    tools = captureTools(registerIacTools);
  });

  it("names the aws call when its output is not JSON", async () => {
    awsWith({ describeStacks: { stdout: "this is not json" } });
    await expect(tools.call("iac_cloudformation_stack_get", { stackName: "web" })).rejects.toThrow(
      "invalid JSON from aws describe-stacks",
    );
  });

  for (const [why, stdout] of [
    ["an array", "[]"],
    ["null", "null"],
    ["a number", "7"],
  ] as const) {
    it(`names the aws call when its output is ${why}, not an object`, async () => {
      awsWith({ describeStacks: { stdout } });
      await expect(
        tools.call("iac_cloudformation_stack_get", { stackName: "web" }),
      ).rejects.toThrow("unexpected reply from aws describe-stacks");
    });
  }

  it("a discard whose describe-change-set fails for another reason than not-found throws aws's exit code", async () => {
    const stub = awsWith({ describeChangeSet: { exitCode: 255, stderr: "AccessDenied: no" } });
    await expect(
      tools.call("iac_cloudformation_changeset_discard", {
        stackName: "web",
        changeSetId: arnOf(goodName),
      }),
    ).rejects.toThrow("aws exited 255: AccessDenied: no");
    expect(subs(stub)).toEqual(["describe-change-set"]);
  });

  it("reports the failed change set, not the failure of the cleanup that follows it", async () => {
    const stub = awsWith({
      describeChangeSet: {
        stdout: JSON.stringify({ Status: "FAILED", StatusReason: "no changes" }),
      },
      deleteChangeSet: { exitCode: 255, stderr: "AccessDenied on delete" },
    });
    await expect(
      tools.call("iac_cloudformation_changeset_create", {
        stackName: "web",
        templateBody: TEMPLATE,
      }),
    ).rejects.toThrow("change set FAILED: no changes");
    // The cleanup was attempted (and failed), and nothing after it ran.
    expect(subs(stub)).toEqual([
      "describe-stacks",
      "create-change-set",
      "describe-change-set",
      "delete-change-set",
    ]);
  });
});

describe("iac changeset_get parameters and size", () => {
  let tools: CapturedTools;
  beforeEach(() => {
    setConnectorMode("gateway");
    tools = captureTools(registerIacTools);
  });
  const get = (): Promise<unknown> =>
    tools.callJson("iac_cloudformation_changeset_get", { stackName: "web", changeSetName: "cs" });

  it("keeps only the keys of well-formed parameters, sorted, and drops entries that are not objects", async () => {
    awsWith({
      describeChangeSet: {
        stdout: JSON.stringify({
          StackName: "web",
          Status: "CREATE_COMPLETE",
          Parameters: ["Env", null, 7, { ParameterKey: "Zone" }, { ParameterKey: "Env" }, {}],
          Changes: [],
        }),
      },
    });
    const r = (await get()) as { parameterKeys: string[] };
    expect(r.parameterKeys).toEqual(["Env", "Zone"]);
  });

  it("refuses a reply over 256 KiB even when it has few changes", async () => {
    const changes = Array.from({ length: 400 }, (_, i) => ({
      ResourceChange: {
        Action: "Add",
        LogicalResourceId: `R${String(i)}`,
        ResourceType: "T",
        PhysicalResourceId: "p".repeat(1000),
      },
    }));
    awsWith({
      describeChangeSet: {
        stdout: JSON.stringify({ StackName: "web", Status: "CREATE_COMPLETE", Changes: changes }),
      },
    });
    await expect(get()).rejects.toThrow("change set too large");
  });
});

describe("iac standalone pre-state of a subject that does not exist", () => {
  let auditDir: string;
  let auditLog: string;

  beforeEach(() => {
    setConnectorMode("standalone");
    auditDir = mkdtempSync(join(tmpdir(), "nimbus-iac-err-audit-"));
    auditLog = join(auditDir, "audit.jsonl");
  });
  afterEach(() => {
    rmSync(auditDir, { recursive: true, force: true });
  });

  function standalone(): CapturedTools {
    const env = {
      NIMBUS_MCP_IAC_WRITE_SCOPE: "dir:infra/prod,stack:web",
      NIMBUS_MCP_AUDIT_LOG: auditLog,
    };
    const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
    Object.assign(process.env, env);
    try {
      return captureStandaloneTools(registerIacTools, { elicitation: true }).tools;
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  }

  const preStateOf = async (): Promise<unknown> => {
    const rows = readFileSync(auditLog, "utf8")
      .trim()
      .split("\n")
      .map(
        (l) =>
          (JSON.parse(l) as { entry: { outcome: string; detail: Record<string, unknown> } }).entry,
      );
    return rows.find((e) => e.outcome === "executed")?.detail["preState"];
  };

  it("records {exists:false} for a discard whose change set is already gone", async () => {
    awsWith({ describeChangeSet: { exitCode: 254, stderr: "ChangeSetNotFound: gone" } });
    await standalone().call("iac_cloudformation_changeset_discard", {
      stackName: "web",
      changeSetId: arnOf(goodName),
    });
    expect(await preStateOf()).toEqual({ exists: false });
  });

  it("records an absent stack, with null status and time, for a deploy to a stack that does not exist yet", async () => {
    awsWith({
      describeChangeSet: {
        stdout: JSON.stringify({
          Status: "CREATE_COMPLETE",
          ExecutionStatus: "AVAILABLE",
          StackName: "web",
          Changes: [],
        }),
      },
    });
    await standalone().call("iac_cloudformation_deploy", {
      stackName: "web",
      templateBody: TEMPLATE,
      changeSetId: arnOf(goodName),
    });
    expect(await preStateOf()).toEqual({ exists: false, stackStatus: null, lastUpdatedTime: null });
  });
});

describe("iac terraform when a file operation fails", () => {
  let tools: CapturedTools;
  beforeEach(() => {
    setConnectorMode("gateway");
    tools = captureTools(registerIacTools);
  });

  it("keeps a new plan when the file system refuses to change its mode", async () => {
    script((cmd) => {
      const out = cmd.find((a) => a.startsWith("-out="));
      if (out !== undefined) writeFileSync(out.slice("-out=".length), "PLAN");
      return { exitCode: 2 };
    });
    // Some network and FAT mounts answer chmod with EPERM.
    const chmod = spyOn(fsPromises, "chmod").mockRejectedValue(
      Object.assign(new Error("EPERM: chmod"), { code: "EPERM" }),
    );
    try {
      const made = (await tools.callJson("iac_terraform_plan", { workingDirectory: "w" })) as {
        planFile: string;
        planSha256: string;
      };
      expect(made.planSha256).toBe(sha("PLAN"));
      expect(existsSync(made.planFile)).toBe(true);
    } finally {
      chmod.mockRestore();
    }
  });

  it("reports an apply as applied when the used plan cannot be removed", async () => {
    const { file, hash } = savedPlan();
    script(() => {
      // A folder in the plan's place makes the removal fail on every system.
      rmSync(file);
      mkdirSync(file);
      return { stdout: "" };
    });
    expect(
      await tools.callJson("iac_terraform_apply", {
        workingDirectory: "w",
        planFile: file,
        planSha256: hash,
      }),
    ).toEqual({ ok: true, status: "applied" });
    expect(existsSync(file)).toBe(true);
  });
});
