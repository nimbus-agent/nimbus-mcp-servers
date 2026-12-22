// Apply, destroy, show and init against saved Terraform plans.

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type CapturedTools,
  captureTools,
  refusalSaying,
  type ScriptedReply,
  type SpawnStub,
  stubSpawnScript,
  withEnv,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { iacTimeHooks, registerIacTools } from "../src/tools.ts";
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

  for (const tool of ["iac_terraform_show_json", "iac_terraform_apply"] as const) {
    it(`${tool} refuses a relative, missing, symlinked or non-file plan file, spawning nothing`, async () => {
      const stub = terraform(0);
      const args = (planFile: string): Record<string, unknown> => ({
        workingDirectory: "w",
        planFile,
        planSha256: "a".repeat(64),
      });
      await expect(tools.call(tool, args("plan.tfplan"))).rejects.toThrow(
        "must be an absolute path",
      );
      await expect(tools.call(tool, args(join(planDir, "missing", "plan.tfplan")))).rejects.toThrow(
        "planFile does not exist",
      );
      const real = savedPlan().file;
      mkdirSync(join(planDir, "l"));
      const link = join(planDir, "l", "plan.tfplan");
      let linked = true;
      try {
        symlinkSync(real, link);
      } catch {
        linked = false;
      }
      if (linked) {
        await expect(tools.call(tool, args(link))).rejects.toThrow("not a link");
      }
      mkdirSync(join(planDir, "d", "plan.tfplan"), { recursive: true });
      await expect(tools.call(tool, args(join(planDir, "d", "plan.tfplan")))).rejects.toThrow(
        "regular file",
      );
      expect(stub.calls).toEqual([]);
    });
  }

  for (const tool of ["iac_terraform_show_json", "iac_terraform_apply"] as const) {
    it(`${tool} refuses a plan outside NIMBUS_IAC_PLAN_DIR: elsewhere, a sibling-prefix dir, a symlinked parent`, async () => {
      const stub = terraform(0);
      const args = (planFile: string): Record<string, unknown> => ({
        workingDirectory: "w",
        planFile,
        planSha256: sha("X"),
      });
      const outside = join(workDir, "plan.tfplan");
      writeFileSync(outside, "X");
      await expect(tools.call(tool, args(outside))).rejects.toThrow("must be inside");
      // A sibling whose name merely starts with the plan dir's.
      const evil = `${planDir}-evil`;
      mkdirSync(evil);
      try {
        writeFileSync(join(evil, "plan.tfplan"), "X");
        await expect(tools.call(tool, args(join(evil, "plan.tfplan")))).rejects.toThrow(
          "must be inside",
        );
      } finally {
        rmSync(evil, { recursive: true, force: true });
      }
      // A symlinked PARENT directory inside the plan dir that points outside.
      const target = mkdtempSync(join(tmpdir(), "nimbus-iac-target-"));
      try {
        writeFileSync(join(target, "plan.tfplan"), "X");
        let linked = true;
        try {
          symlinkSync(target, join(planDir, "parent"), "junction");
        } catch {
          linked = false;
        }
        if (linked) {
          await expect(
            tools.call(tool, args(join(planDir, "parent", "plan.tfplan"))),
          ).rejects.toThrow("must be inside");
        }
      } finally {
        rmSync(target, { recursive: true, force: true });
      }
      expect(stub.calls).toEqual([]);
    });

    it(`${tool} needs NIMBUS_IAC_PLAN_DIR and refuses device and network paths`, async () => {
      const { file, hash } = savedPlan();
      const stub = terraform(0);
      const args = (planFile: string): Record<string, unknown> => ({
        workingDirectory: "w",
        planFile,
        planSha256: hash,
      });
      await withEnv({ NIMBUS_IAC_PLAN_DIR: undefined }, async () => {
        await expect(tools.call(tool, args(file))).rejects.toThrow(/NIMBUS_IAC_PLAN_DIR/);
      });
      const bads = [
        String.raw`\?\C:\x\plan.tfplan`,
        String.raw`\.\C:\plan.tfplan`,
        String.raw`\host\share\plan.tfplan`,
      ];
      for (const bad of bads) {
        await expect(tools.call(tool, args(bad))).rejects.toThrow("device or network path");
      }
      expect(stub.calls).toEqual([]);
    });
  }

  it("apply takes only plan.tfplan and destroy only destroy.tfplan, in the handler", async () => {
    const stub = terraform(0);
    const plan = savedPlan("P", "plan.tfplan");
    const destroy = savedPlan("D", "destroy.tfplan");
    await expect(
      tools.call("iac_terraform_apply", {
        workingDirectory: "w",
        planFile: destroy.file,
        planSha256: destroy.hash,
      }),
    ).rejects.toThrow("must be named plan.tfplan");
    await expect(
      tools.call("iac_terraform_destroy", {
        workingDirectory: "w",
        planFile: plan.file,
        planSha256: plan.hash,
      }),
    ).rejects.toThrow("must be named destroy.tfplan");
    expect(stub.calls).toEqual([]);
  });

  it("show_json accepts either kind of plan", async () => {
    terraform(0);
    for (const name of ["plan.tfplan", "destroy.tfplan"]) {
      const { file } = savedPlan("B", name);
      expect(
        await tools.callJson("iac_terraform_show_json", { workingDirectory: "w", planFile: file }),
      ).toMatchObject({ planSha256: sha("B") });
    }
  });

  it("plan saves plan.tfplan and destroy_plan saves destroy.tfplan", async () => {
    terraform(2);
    const a = (await tools.callJson("iac_terraform_plan", { workingDirectory: "w" })) as {
      planFile: string;
    };
    const b = (await tools.callJson("iac_terraform_destroy_plan", { workingDirectory: "w" })) as {
      planFile: string;
    };
    expect(a.planFile.endsWith(`${"/"}plan.tfplan`) || a.planFile.endsWith("plan.tfplan")).toBe(
      true,
    );
    expect(b.planFile.endsWith("destroy.tfplan")).toBe(true);
  });

  it("refresh-only plan adds -refresh-only and saves refresh.tfplan", async () => {
    const stub = terraform(2);
    const r = (await tools.callJson("iac_terraform_plan_refresh_only", {
      workingDirectory: "infra/prod",
    })) as { planFile: string; hasChanges: boolean };
    expect(r.hasChanges).toBe(true);
    expect(r.planFile.endsWith("refresh.tfplan")).toBe(true);
    expect(stub.calls[0]?.command.slice(0, 5)).toEqual([
      "terraform",
      "-chdir=infra/prod",
      "plan",
      "-refresh-only",
      "-input=false",
    ]);
  });

  describe("refresh-only apply", () => {
    const show = (json: string): SpawnStub =>
      script((cmd) => (cmd.includes("show") ? { stdout: json } : { stdout: "" }));
    const run = (file: string, hash: string): Promise<unknown> =>
      tools.callJson("iac_terraform_apply_refresh_only", {
        workingDirectory: "w",
        planFile: file,
        planSha256: hash,
      });

    it("takes only refresh.tfplan", async () => {
      const stub = terraform(0);
      const plan = savedPlan("P", "plan.tfplan");
      await expect(run(plan.file, plan.hash)).rejects.toThrow("must be named refresh.tfplan");
      for (const tool of ["iac_terraform_apply", "iac_terraform_destroy"]) {
        const r = savedPlan("R", "refresh.tfplan");
        await expect(
          tools.call(tool, { workingDirectory: "w", planFile: r.file, planSha256: r.hash }),
        ).rejects.toThrow("must be named");
      }
      expect(stub.calls).toEqual([]);
    });

    it("shows the plan, then applies the same real file, then removes it", async () => {
      const { file, hash } = savedPlan("R", "refresh.tfplan");
      const real = realpathSync.native(file);
      const stub = show(
        JSON.stringify({
          resource_changes: [
            { mode: "managed", change: { actions: ["no-op"] } },
            { mode: "data", change: { actions: ["read"] } },
          ],
        }),
      );
      expect(await run(file, hash)).toEqual({ ok: true, status: "applied" });
      expect(stub.calls.map((c) => c.command)).toEqual([
        ["terraform", "-chdir=w", "show", "-json", "-no-color", real],
        ["terraform", "-chdir=w", "apply", "-input=false", "-no-color", real],
      ]);
      expect(existsSync(file)).toBe(false);
    });

    it("applies a plan with no resource_changes key", async () => {
      const { file, hash } = savedPlan("R", "refresh.tfplan");
      show("{}");
      expect(await run(file, hash)).toEqual({ ok: true, status: "applied" });
    });

    for (const [why, json] of [
      ["an update", { resource_changes: [{ mode: "managed", change: { actions: ["update"] } }] }],
      ["a replace", { resource_changes: [{ change: { actions: ["delete", "create"] } }] }],
      [
        "a managed read",
        { resource_changes: [{ mode: "managed", change: { actions: ["read"] } }] },
      ],
      ["a row with no actions", { resource_changes: [{ change: {} }] }],
      ["a changes value that is not a list", { resource_changes: "x" }],
      ["a saved provider action and no resource changes", { action_invocations: [{ a: 1 }] }],
      ["an action_invocations value that is not a list", { action_invocations: "x" }],
    ] as const) {
      it(`refuses a plan that holds ${why}, and never applies`, async () => {
        const { file, hash } = savedPlan("R", "refresh.tfplan");
        const stub = show(JSON.stringify(json));
        await expect(run(file, hash)).rejects.toThrow(/not a refresh-only plan|not a list/);
        expect(stub.calls.map((c) => c.command[2])).toEqual(["show"]);
        expect(existsSync(file)).toBe(true);
      });
    }

    it("refuses a show that prints no JSON or fails", async () => {
      const { file, hash } = savedPlan("R", "refresh.tfplan");
      show("not json");
      await expect(run(file, hash)).rejects.toThrow("did not print JSON");
      script(() => ({ exitCode: 1, stderr: "boom" }));
      await expect(run(file, hash)).rejects.toThrow("terraform exited 1: boom");
    });

    it("refuses a show larger than the bound", async () => {
      const { file, hash } = savedPlan("R", "refresh.tfplan");
      show(`{"x":"${"a".repeat(4 * 1024 * 1024)}"}`);
      await expect(run(file, hash)).rejects.toThrow("plan JSON too large");
    });

    it("spawns nothing when the hash is not the approved one", async () => {
      const { file } = savedPlan("R", "refresh.tfplan");
      const stub = terraform(0);
      await expect(run(file, "0".repeat(64))).rejects.toThrow("does not match the approved hash");
      expect(stub.calls).toEqual([]);
    });

    it("throws terraform's stderr when the apply fails, keeping the plan", async () => {
      const { file, hash } = savedPlan("R", "refresh.tfplan");
      script((cmd) =>
        cmd.includes("show") ? { stdout: "{}" } : { exitCode: 1, stderr: "Saved plan is stale" },
      );
      await expect(run(file, hash)).rejects.toThrow("terraform exited 1: Saved plan is stale");
      expect(existsSync(file)).toBe(true);
    });
  });

  it("refuses a flag-shaped plan file at the schema", async () => {
    const stub = terraform(0);
    await expect(
      tools.call("iac_terraform_show_json", { workingDirectory: "w", planFile: "-x" }),
    ).rejects.toThrow(refusalSaying('must not start with "-"'));
    expect(stub.calls).toEqual([]);
  });

  for (const [tool, name] of [
    ["iac_terraform_apply", "plan.tfplan"],
    ["iac_terraform_destroy", "destroy.tfplan"],
  ] as const) {
    it(`${tool} applies the SAME (real) plan file it hashed, with no -auto-approve and no -destroy, then removes it`, async () => {
      const { file, hash } = savedPlan("APPROVED-PLAN", name);
      const real = realpathSync.native(file);
      const stub = terraform(0);
      expect(
        await tools.callJson(tool, { workingDirectory: "w", planFile: file, planSha256: hash }),
      ).toEqual({ ok: true, status: "applied" });
      expect(stub.calls.map((c) => c.command)).toEqual([
        ["terraform", "-chdir=w", "apply", "-input=false", "-no-color", real],
      ]);
      expect(existsSync(file)).toBe(false);
      expect(stub.calls[0]?.env["TF_IN_AUTOMATION"]).toBe("1");
      expect(stub.calls[0]?.env["TF_INPUT"]).toBe("0");
    });

    it(`${tool} spawns nothing when the plan file is not the approved one`, async () => {
      const { file } = savedPlan("APPROVED-PLAN", name);
      const stub = terraform(0);
      await expect(
        tools.call(tool, { workingDirectory: "w", planFile: file, planSha256: "0".repeat(64) }),
      ).rejects.toThrow("plan file does not match the approved hash");
      expect(stub.calls).toEqual([]);
    });

    it(`${tool} throws terraform's exit code and stderr, keeping the plan`, async () => {
      const { file, hash } = savedPlan("APPROVED-PLAN", name);
      script(() => ({ exitCode: 1, stderr: "Saved plan is stale" }));
      await expect(
        tools.call(tool, { workingDirectory: "w", planFile: file, planSha256: hash }),
      ).rejects.toThrow("terraform exited 1: Saved plan is stale");
    });
  }

  it("refuses an uppercase or short hash at the schema", async () => {
    const { file } = savedPlan();
    for (const planSha256 of ["A".repeat(64), "a".repeat(63)]) {
      await expect(
        tools.call("iac_terraform_apply", { workingDirectory: "w", planFile: file, planSha256 }),
      ).rejects.toThrow();
    }
  });

  describe("init", () => {
    it("runs exactly terraform init, non-interactive, in automation mode, and says initialized", async () => {
      const stub = script(() => ({ stdout: "Terraform has been successfully initialized!" }));
      expect(
        await tools.callJson("iac_terraform_init", { workingDirectory: "infra/prod" }),
      ).toEqual({ ok: true, status: "initialized" });
      expect(stub.calls.map((c) => c.command)).toEqual([
        ["terraform", "-chdir=infra/prod", "init", "-input=false", "-no-color"],
      ]);
      expect(stub.calls[0]?.env["TF_IN_AUTOMATION"]).toBe("1");
      expect(stub.calls[0]?.env["TF_INPUT"]).toBe("0");
    });

    it("needs no NIMBUS_IAC_PLAN_DIR: it saves no plan", async () => {
      delete process.env["NIMBUS_IAC_PLAN_DIR"];
      const stub = script(() => ({ stdout: "" }));
      expect(await tools.callJson("iac_terraform_init", { workingDirectory: "w" })).toEqual({
        ok: true,
        status: "initialized",
      });
      expect(stub.calls).toHaveLength(1);
    });

    it("throws terraform's exit code and at most 500 characters of its stderr", async () => {
      script(() => ({
        exitCode: 1,
        stderr: `Error: Backend configuration changed${"x".repeat(900)}`,
      }));
      const err = await tools
        .call("iac_terraform_init", { workingDirectory: "w" })
        .catch((e: unknown) => e);
      expect((err as Error).message).toStartWith(
        "terraform exited 1: Error: Backend configuration changed",
      );
      expect((err as Error).message).toHaveLength("terraform exited 1: ".length + 500);
    });

    it("takes no flag from the caller: an extra field never reaches argv", async () => {
      const stub = script(() => ({ stdout: "" }));
      await tools.call("iac_terraform_init", {
        workingDirectory: "w",
        upgrade: true,
        reconfigure: true,
        args: ["-upgrade", "-migrate-state", "-backend-config=bucket=evil"],
        backendConfig: "bucket=evil",
      });
      expect(stub.calls.map((c) => c.command)).toEqual([
        ["terraform", "-chdir=w", "init", "-input=false", "-no-color"],
      ]);
    });

    it("refuses a flag-shaped or control-character directory at the schema", async () => {
      const stub = script(() => ({ stdout: "" }));
      for (const [workingDirectory, refusal] of [
        ["-upgrade", 'must not start with "-"'],
        ["-backend-config=bucket=evil", 'must not start with "-"'],
        ["w\n-reconfigure", "must not contain control characters"],
      ] as const) {
        await expect(tools.call("iac_terraform_init", { workingDirectory })).rejects.toThrow(
          refusalSaying(refusal),
        );
      }
      expect(stub.calls).toEqual([]);
    });
  });
});
