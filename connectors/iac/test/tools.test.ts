import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type CapturedTools,
  captureStandaloneTools,
  captureTools,
  type ScriptedReply,
  type SpawnStub,
  stubSpawnScript,
  withEnv,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { IAC_TOOL_NAMES, iacTimeHooks, registerIacTools } from "../src/tools.ts";
import { ENV_KEYS, realHooks, savePlanIn, sha, terraformReply } from "./iac-fixtures.ts";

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

describe("iac terraform (gateway mode)", () => {
  let tools: CapturedTools;
  beforeEach(() => {
    setConnectorMode("gateway");
    tools = captureTools(registerIacTools);
  });

  it("registers exactly IAC_TOOL_NAMES, in order", () => {
    expect(tools.registrationOrder()).toEqual([...IAC_TOOL_NAMES]);
  });

  it("plan runs the exact argv, in automation mode, and reports the saved plan", async () => {
    const stub = terraform(2);
    const r = (await tools.callJson("iac_terraform_plan", { workingDirectory: "infra/prod" })) as {
      planId: string;
      planFile: string;
      planSha256: string;
      hasChanges: boolean;
    };
    expect(r.hasChanges).toBe(true);
    expect(r.planId).toMatch(/^[0-9a-f]{32}$/);
    expect(r.planFile).toBe(join(planDir, r.planId, "plan.tfplan"));
    expect(r.planSha256).toBe(sha("PLAN-BYTES"));
    expect(stub.calls.map((c) => c.command)).toEqual([
      [
        "terraform",
        "-chdir=infra/prod",
        "plan",
        "-input=false",
        "-no-color",
        "-detailed-exitcode",
        "-lock-timeout=30s",
        `-out=${r.planFile}`,
      ],
    ]);
    expect(stub.calls[0]?.env["TF_IN_AUTOMATION"]).toBe("1");
    expect(stub.calls[0]?.env["TF_INPUT"]).toBe("0");
  });

  it("destroy plan adds -destroy right after plan", async () => {
    const stub = terraform(0);
    const r = (await tools.callJson("iac_terraform_destroy_plan", {
      workingDirectory: "infra/prod",
    })) as { hasChanges: boolean };
    expect(r.hasChanges).toBe(false);
    expect(stub.calls[0]?.command.slice(0, 5)).toEqual([
      "terraform",
      "-chdir=infra/prod",
      "plan",
      "-destroy",
      "-input=false",
    ]);
  });

  it("exit 1 throws the stderr and leaves no plan directory behind", async () => {
    terraform(1);
    await expect(
      tools.call("iac_terraform_plan", { workingDirectory: "infra/prod" }),
    ).rejects.toThrow("terraform exited 1: Error: boom");
    expect(readdirSync(planDir)).toEqual([]);
  });

  it("two plans get different plan ids and directories", async () => {
    terraform(2);
    const a = (await tools.callJson("iac_terraform_plan", { workingDirectory: "a" })) as {
      planId: string;
    };
    const b = (await tools.callJson("iac_terraform_plan", { workingDirectory: "a" })) as {
      planId: string;
    };
    expect(a.planId).not.toBe(b.planId);
    expect(readdirSync(planDir).sort()).toEqual([a.planId, b.planId].sort());
  });

  it("refuses a missing, relative or non-directory NIMBUS_IAC_PLAN_DIR before spawning", async () => {
    const stub = terraform(2);
    const notDir = join(workDir, "file");
    writeFileSync(notDir, "x");
    for (const value of [undefined, "relative/dir", notDir, join(workDir, "nope")]) {
      await withEnv({ NIMBUS_IAC_PLAN_DIR: value }, async () => {
        await expect(tools.call("iac_terraform_plan", { workingDirectory: "a" })).rejects.toThrow(
          /NIMBUS_IAC_PLAN_DIR/,
        );
      });
    }
    expect(stub.calls).toEqual([]);
  });

  it("refuses a symlinked NIMBUS_IAC_PLAN_DIR", async () => {
    const stub = terraform(2);
    const link = join(workDir, "link");
    try {
      symlinkSync(planDir, link, "junction");
    } catch {
      return; // cannot create links on this machine
    }
    await withEnv({ NIMBUS_IAC_PLAN_DIR: link }, async () => {
      await expect(tools.call("iac_terraform_plan", { workingDirectory: "a" })).rejects.toThrow(
        "must be a real directory",
      );
    });
    expect(stub.calls).toEqual([]);
  });

  it("show_json runs the exact argv and returns the JSON text", async () => {
    const { file } = savedPlan();
    const stub = terraform(0);
    expect(
      await tools.callJson("iac_terraform_show_json", { workingDirectory: "w", planFile: file }),
    ).toEqual({ planJson: '{"format_version":"1.2"}', planSha256: sha("APPROVED-PLAN") });
    expect(stub.calls[0]?.command).toEqual([
      "terraform",
      "-chdir=w",
      "show",
      "-json",
      "-no-color",
      realpathSync.native(file),
    ]);
    expect(stub.calls[0]?.env["TF_INPUT"]).toBe("0");
  });

  it("show_json refuses non-JSON, an oversize result and a failing exit", async () => {
    const { file } = savedPlan();
    script(() => ({ stdout: "not json" }));
    await expect(
      tools.call("iac_terraform_show_json", { workingDirectory: "w", planFile: file }),
    ).rejects.toThrow("did not print JSON");
    script(() => ({ stdout: `"${"x".repeat(4 * 1024 * 1024)}"` }));
    await expect(
      tools.call("iac_terraform_show_json", { workingDirectory: "w", planFile: file }),
    ).rejects.toThrow("plan JSON too large");
    script(() => ({ exitCode: 1, stderr: "no init" }));
    await expect(
      tools.call("iac_terraform_show_json", { workingDirectory: "w", planFile: file }),
    ).rejects.toThrow("terraform exited 1: no init");
  });
});

// ---------------------------------------------------------------------------
// Pulumi

describe("iac pulumi", () => {
  it("preview is unchanged", async () => {
    setConnectorMode("gateway");
    const tools = captureTools(registerIacTools);
    const stub = script(() => ({ stdout: "" }));
    expect(await tools.callJson("iac_pulumi_preview", { workingDirectory: "stacks/web" })).toEqual({
      ok: true,
    });
    expect(stub.calls.map((c) => c.command)).toEqual([
      ["pulumi", "preview", "--cwd", "stacks/web", "--non-interactive"],
    ]);
  });

  it("up always throws and spawns nothing, in gateway mode", async () => {
    setConnectorMode("gateway");
    const tools = captureTools(registerIacTools);
    const stub = script(() => ({ stdout: "" }));
    await expect(tools.call("iac_pulumi_up", { workingDirectory: "stacks/web" })).rejects.toThrow(
      "iac_pulumi_up is refused: Pulumi saved update plans are documented as experimental",
    );
    expect(stub.calls).toEqual([]);
  });

  it("up is refused standalone without a prompt, even in scope", async () => {
    setConnectorMode("standalone");
    const stub = script(() => ({ stdout: "" }));
    const cap = await withEnv(
      { NIMBUS_MCP_IAC_WRITE_SCOPE: "dir:stacks/web", NIMBUS_MCP_AUDIT_LOG: undefined },
      () => captureStandaloneTools(registerIacTools, { elicitation: true }),
    );
    const answer = (await cap.tools.callJson("iac_pulumi_up", {
      workingDirectory: "stacks/web",
    })) as { ok: boolean; error: string };
    expect(answer.ok).toBe(false);
    expect(answer.error).toContain("no plan-bound apply exists");
    expect(cap.prompts).toEqual([]);
    expect(stub.calls).toEqual([]);
  });
});
