// The IaC tools outside the gateway: consent, scope and refusals.

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  byToolName,
  captureStandaloneTools,
  type ScriptedReply,
  type SpawnStub,
  stubSpawnScript,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { IAC_TOOL_NAMES, iacTimeHooks, registerIacTools } from "../src/tools.ts";
import {
  arnOf,
  awsReply,
  ENV_KEYS,
  goodName,
  newWorld,
  realHooks,
  savePlanIn,
  TEMPLATE,
  terraformReply,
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

// ---------------------------------------------------------------------------
// Terraform

const terraform = (planExit: number, planBytes?: string): SpawnStub =>
  script(terraformReply(planExit, planBytes));

const savedPlan = (bytes = "APPROVED-PLAN", name = "plan.tfplan") =>
  savePlanIn(planDir, bytes, name);

const aws = (w: World): SpawnStub => script(awsReply(w));

// ---------------------------------------------------------------------------
// Standalone consent kit

describe("iac standalone mode", () => {
  let auditDir: string;
  let auditLog: string;

  beforeEach(() => {
    setConnectorMode("standalone");
    auditDir = mkdtempSync(join(tmpdir(), "nimbus-iac-audit-"));
    auditLog = join(auditDir, "audit.jsonl");
  });
  afterEach(() => {
    rmSync(auditDir, { recursive: true, force: true });
  });

  function standalone(elicitation: boolean): ReturnType<typeof captureStandaloneTools> {
    return withEnvSync(
      {
        NIMBUS_MCP_IAC_WRITE_SCOPE: "dir:infra/prod,stack:web",
        NIMBUS_MCP_AUDIT_LOG: auditLog,
        NIMBUS_MCP_WRITE_BUDGET: undefined,
      },
      () => captureStandaloneTools(registerIacTools, { elicitation }),
    );
  }

  type Entry = { tool: string; outcome: string; detail: Record<string, unknown> };
  const entries = (): Entry[] =>
    readFileSync(auditLog, "utf8")
      .trim()
      .split("\n")
      .map((l) => (JSON.parse(l) as { entry: Entry }).entry);

  it("offers the reads and the prepare tools to a client that cannot prompt, the writes only to one that can", () => {
    expect(standalone(false).tools.names()).toEqual(
      [
        "iac_terraform_plan",
        "iac_terraform_destroy_plan",
        "iac_terraform_show_json",
        "iac_terraform_plan_refresh_only",
        "iac_cloudformation_changeset_create",
        "iac_cloudformation_stack_get",
        "iac_cloudformation_changesets_list",
        "iac_cloudformation_changeset_get",
        "iac_pulumi_preview",
      ].sort(byToolName),
    );
    expect(standalone(true).tools.names()).toEqual([...IAC_TOOL_NAMES].sort(byToolName));
  });

  it("init is a write: it runs in scope only after the human approved it, and is audited", async () => {
    const cap = standalone(true);
    const stub = script(() => ({ stdout: "" }));
    expect(
      await cap.tools.callJson("iac_terraform_init", { workingDirectory: "infra/prod" }),
    ).toEqual({ ok: true, status: "initialized" });
    expect(cap.prompts).toHaveLength(1);
    expect(cap.prompts[0]).toContain("iac.terraform.init");
    expect(stub.calls).toHaveLength(1);
    expect(entries().find((e) => e.outcome === "executed")?.detail["preState"]).toEqual({
      workingDirectory: "infra/prod",
    });
  });

  it("init refuses an out-of-scope directory without prompting or running terraform", async () => {
    const cap = standalone(true);
    const stub = script(() => ({ stdout: "" }));
    expect(
      await cap.tools.callJson("iac_terraform_init", { workingDirectory: "infra/dev" }),
    ).toEqual({
      ok: false,
      error: "out of scope: dir:infra/dev is not in NIMBUS_MCP_IAC_WRITE_SCOPE",
    });
    expect(cap.prompts).toEqual([]);
    expect(stub.calls).toEqual([]);
  });

  it("refuses a prepare tool out of scope, with no spawn and no prompt", async () => {
    const cap = standalone(true);
    const stub = terraform(2);
    expect(
      await cap.tools.callJson("iac_terraform_plan", { workingDirectory: "infra/dev" }),
    ).toEqual({
      ok: false,
      error: "out of scope: dir:infra/dev is not in NIMBUS_MCP_IAC_WRITE_SCOPE",
    });
    expect(stub.calls).toEqual([]);
    expect(cap.prompts).toEqual([]);
  });

  it("runs a prepare tool in scope, audits it as prepared and never prompts", async () => {
    const cap = standalone(true);
    terraform(2);
    const r = (await cap.tools.callJson("iac_terraform_plan", {
      workingDirectory: "infra/prod",
    })) as { hasChanges: boolean };
    expect(r.hasChanges).toBe(true);
    expect(cap.prompts).toEqual([]);
    expect(entries().map((e) => [e.tool, e.outcome])).toEqual([["iac_terraform_plan", "prepared"]]);
  });

  it("checks a CloudFormation prepare against a stack: term, not a dir: one", async () => {
    const cap = standalone(true);
    const stub = aws(newWorld());
    expect(
      await cap.tools.callJson("iac_cloudformation_changeset_create", {
        stackName: "infra/prod",
        templateBody: "{}",
      }),
    ).toEqual({
      ok: false,
      error: "out of scope: stack:infra/prod is not in NIMBUS_MCP_IAC_WRITE_SCOPE",
    });
    expect(stub.calls).toEqual([]);
  });

  it("prompts for an apply and records its identifying parameters as the pre-state", async () => {
    const cap = standalone(true);
    const { file, hash } = savedPlan();
    terraform(0);
    expect(
      await cap.tools.callJson("iac_terraform_apply", {
        workingDirectory: "infra/prod",
        planFile: file,
        planSha256: hash,
      }),
    ).toEqual({ ok: true, status: "applied" });
    expect(cap.prompts).toHaveLength(1);
    expect(entries().find((e) => e.outcome === "executed")?.detail["preState"]).toEqual({
      workingDirectory: "infra/prod",
      planFile: file,
      planSha256: hash,
    });
  });

  it("shows what the plan would do in the approval prompt", async () => {
    const cap = standalone(true);
    const { file, hash } = savedPlan();
    const change = (address: string, ...actions: string[]) => ({ address, change: { actions } });
    script((cmd) => ({
      stdout: cmd.includes("show")
        ? JSON.stringify({
            resource_changes: [
              change("aws_vpc.new", "create"),
              change("aws_db.main", "delete", "create"),
              change("aws_s3.logs", "delete"),
              change("aws_vpc.same", "no-op"),
            ],
          })
        : "",
    }));
    const args = { workingDirectory: "infra/prod", planFile: file, planSha256: hash };
    expect(await cap.tools.callJson("iac_terraform_apply", args)).toEqual({
      ok: true,
      status: "applied",
    });
    const prompt = cap.prompts[0] ?? "";
    expect(prompt).toContain('"replace": 1');
    expect(prompt).toContain("aws_db.main");
    expect(prompt).toContain("aws_s3.logs");
    expect(prompt).not.toContain("aws_vpc");
  });

  it("says when there is no summary, and still asks", async () => {
    const cap = standalone(true);
    const { file, hash } = savedPlan();
    script((cmd) => ({ stdout: "", exitCode: cmd.includes("show") ? 1 : 0 }));
    const args = { workingDirectory: "infra/prod", planFile: file, planSha256: hash };
    await cap.tools.callJson("iac_terraform_apply", args);
    expect(cap.prompts[0]).toContain("summary not available: terraform show exited 1");
  });

  for (const [why, shown, said] of [
    ["is over the size bound", `{"x":"${"a".repeat(4 * 1024 * 1024)}"}`, "the plan is too large"],
    ["is not JSON", "Terraform has crashed!", "terraform show did not print JSON"],
  ] as const) {
    it(`says there is no summary when what terraform shows ${why}, and still asks`, async () => {
      const cap = standalone(true);
      const { file, hash } = savedPlan();
      script((cmd) => ({ stdout: cmd.includes("show") ? shown : "" }));
      const args = { workingDirectory: "infra/prod", planFile: file, planSha256: hash };
      expect(await cap.tools.callJson("iac_terraform_apply", args)).toEqual({
        ok: true,
        status: "applied",
      });
      expect(cap.prompts[0]).toContain(`summary not available: ${said}`);
    });
  }

  it("asks nothing about a plan file that is not the one its hash names", async () => {
    const cap = standalone(true);
    const { file } = savedPlan();
    const stub = terraform(0);
    const args = { workingDirectory: "infra/prod", planFile: file, planSha256: "a".repeat(64) };
    expect(await cap.tools.callJson("iac_terraform_apply", args)).toEqual({
      ok: false,
      error: "plan file does not match the approved hash",
    });
    expect(cap.prompts).toEqual([]);
    expect(stub.calls).toEqual([]);
  });

  it("removes plans over a day old when a new one is made, and nothing else", async () => {
    const cap = standalone(true);
    terraform(2);
    const old = new Date(Date.now() - 25 * 60 * 60 * 1000);
    const folder = (name: string, files: string[], when?: Date): string => {
      const dir = join(planDir, name);
      mkdirSync(dir);
      for (const f of files) {
        writeFileSync(join(dir, f), "x");
        if (when !== undefined) utimesSync(join(dir, f), when, when);
      }
      if (when !== undefined) utimesSync(dir, when, when);
      return dir;
    };
    const gone = folder("a".repeat(32), ["plan.tfplan"], old);
    const kept = [
      folder("b".repeat(32), ["plan.tfplan"]),
      folder("c".repeat(32), ["plan.tfplan", "notes.txt"], old),
      folder("mine", ["plan.tfplan"], old),
    ];
    await cap.tools.callJson("iac_terraform_plan", { workingDirectory: "infra/prod" });
    expect(existsSync(gone)).toBe(false);
    expect(kept.map((d) => existsSync(d))).toEqual([true, true, true]);
  });

  it("refuses a relative plan file before scope, budget or prompt", async () => {
    const cap = standalone(true);
    const stub = terraform(0);
    expect(
      await cap.tools.callJson("iac_terraform_destroy", {
        workingDirectory: "infra/prod",
        planFile: "rel.tfplan",
        planSha256: "a".repeat(64),
      }),
    ).toEqual({ ok: false, error: "planFile must be an absolute path" });
    expect(cap.prompts).toEqual([]);
    expect(stub.calls).toEqual([]);
  });

  it("refuses a change set built for another template before any prompt", async () => {
    const cap = standalone(true);
    const stub = aws(newWorld());
    const answer = (await cap.tools.callJson("iac_cloudformation_deploy", {
      stackName: "web",
      templateBody: TEMPLATE,
      changeSetId: arnOf(`nimbus-${"0".repeat(64)}-0123456789ab`),
    })) as { error: string };
    expect(answer.error).toContain("not made for this template");
    expect(cap.prompts).toEqual([]);
    expect(stub.calls).toEqual([]);
  });

  it("records the stack's state as a deploy's pre-state", async () => {
    const cap = standalone(true);
    aws(newWorld({ stackStatus: "UPDATE_COMPLETE" }));
    await cap.tools.call("iac_cloudformation_deploy", {
      stackName: "web",
      templateBody: TEMPLATE,
      changeSetId: arnOf(goodName()),
    });
    expect(entries().find((e) => e.outcome === "executed")?.detail["preState"]).toEqual({
      exists: true,
      stackStatus: "UPDATE_COMPLETE",
      lastUpdatedTime: "2026-01-01T00:00:00Z",
    });
  });

  it("records the change set's state as a discard's pre-state", async () => {
    const cap = standalone(true);
    aws(newWorld());
    await cap.tools.call("iac_cloudformation_changeset_discard", {
      stackName: "web",
      changeSetId: arnOf(goodName()),
    });
    expect(entries().find((e) => e.outcome === "executed")?.detail["preState"]).toEqual({
      exists: true,
      status: "CREATE_COMPLETE",
      executionStatus: "AVAILABLE",
    });
  });
});

/** `withEnv` for a synchronous body: the kit reads its env while registering. */
function withEnvSync<T>(env: Record<string, string | undefined>, fn: () => T): T {
  const saved = new Map<string, string | undefined>();
  for (const [k, v] of Object.entries(env)) {
    saved.set(k, process.env[k]);
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return fn();
  } finally {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}
