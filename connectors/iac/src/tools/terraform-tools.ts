/** Terraform tools: the prepare reads, apply, destroy and init. */

import { readFile } from "node:fs/promises";
import { z } from "zod";
import { cliArg } from "../../../../shared/cli-json-kit.ts";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import { runCliCode } from "../../../../shared/run-cli-json.ts";
import type { IacRegistrars } from "./registrars.ts";
import {
  DESTROY_PLAN_NAME,
  PLAN_NAME,
  planFileArg,
  planFilePathProblem,
  REFRESH_PLAN_NAME,
  resolvePlanFile,
  sha256Hex,
  sha256Of,
} from "./terraform-plan-files.ts";
import { planSummaryForPrompt } from "./terraform-plan-summary.ts";
import {
  PLAN_JSON_MAX_BYTES,
  terraformApplyPlan,
  terraformEnv,
  terraformInit,
  terraformPlan,
} from "./terraform-run.ts";

export function registerTerraformTools(kit: IacRegistrars): void {
  const { dirScope, registerPrepareTool, registerWriteTool } = kit;

  registerPrepareTool(
    "iac_terraform_plan",
    { scopeTargetOf: dirScope },
    "Run terraform plan in a directory and save the plan under NIMBUS_IAC_PLAN_DIR. Returns the plan id, file, its SHA-256 and whether it has changes.",
    z.object({ workingDirectory: cliArg }),
    (p) => terraformPlan(p.workingDirectory, "apply"),
  );

  registerPrepareTool(
    "iac_terraform_destroy_plan",
    { scopeTargetOf: dirScope },
    "Run terraform plan -destroy in a directory and save the plan under NIMBUS_IAC_PLAN_DIR.",
    z.object({ workingDirectory: cliArg }),
    (p) => terraformPlan(p.workingDirectory, "destroy"),
  );

  registerPrepareTool(
    "iac_terraform_plan_refresh_only",
    { scopeTargetOf: dirScope },
    "Run terraform plan -refresh-only in a directory and save the plan (refresh.tfplan) under NIMBUS_IAC_PLAN_DIR. Returns the plan id, file, its SHA-256 and whether the state would change.",
    z.object({ workingDirectory: cliArg }),
    (p) => terraformPlan(p.workingDirectory, "refresh-only"),
  );

  registerPrepareTool(
    "iac_terraform_show_json",
    { scopeTargetOf: dirScope },
    "Render a saved terraform plan file as JSON (terraform show -json).",
    z.object({ workingDirectory: cliArg, planFile: planFileArg }),
    async (p) => {
      const planFile = await resolvePlanFile(p.planFile, [
        PLAN_NAME,
        DESTROY_PLAN_NAME,
        REFRESH_PLAN_NAME,
      ]);
      // Read once, immediately before the show: the hash is of the bytes the owner is shown.
      const planSha256 = sha256Of(await readFile(planFile));
      const r = await runCliCode(
        ["terraform", `-chdir=${p.workingDirectory}`, "show", "-json", "-no-color", planFile],
        terraformEnv(),
      );
      if (r.code !== 0) {
        throw new Error(`terraform exited ${String(r.code)}: ${r.stderr.slice(0, 500)}`);
      }
      if (Buffer.byteLength(r.stdout, "utf8") > PLAN_JSON_MAX_BYTES) {
        throw new Error("plan JSON too large");
      }
      try {
        JSON.parse(r.stdout);
      } catch {
        throw new Error("terraform show -json did not print JSON");
      }
      return jsonResult({ planJson: r.stdout, planSha256 });
    },
  );

  const applyShape = {
    workingDirectory: cliArg,
    planFile: planFileArg,
    planSha256: sha256Hex,
  };

  const applyPreState = (p: {
    workingDirectory: string;
    planFile: string;
    planSha256: string;
  }): Promise<Record<string, unknown>> =>
    Promise.resolve({
      workingDirectory: p.workingDirectory,
      planFile: p.planFile,
      planSha256: p.planSha256,
    });

  registerWriteTool(
    "iac_terraform_apply",
    {
      mutates: "iac.terraform.apply",
      // Applying infrastructure cannot be undone from its own result; the plan's identity is the
      // record.
      recoverable: false,
      capturePreState: applyPreState,
      scopeTargetOf: dirScope,
      refuseBefore: (p) => planFilePathProblem(p.planFile, [PLAN_NAME]),
      summarize: (p) => planSummaryForPrompt(p, PLAN_NAME),
    },
    "Apply a saved terraform plan file (plan.tfplan) whose SHA-256 matches the approved one.",
    z.object(applyShape),
    (p) => terraformApplyPlan(p, PLAN_NAME),
  );

  registerWriteTool(
    "iac_terraform_destroy",
    {
      mutates: "iac.terraform.destroy",
      recoverable: false,
      capturePreState: applyPreState,
      scopeTargetOf: dirScope,
      refuseBefore: (p) => planFilePathProblem(p.planFile, [DESTROY_PLAN_NAME]),
      summarize: (p) => planSummaryForPrompt(p, DESTROY_PLAN_NAME),
    },
    "Apply a saved terraform destroy plan file (destroy.tfplan) whose SHA-256 matches the approved one.",
    z.object(applyShape),
    (p) => terraformApplyPlan(p, DESTROY_PLAN_NAME),
  );

  registerWriteTool(
    "iac_terraform_apply_refresh_only",
    {
      mutates: "iac.terraform.apply_refresh_only",
      // Accepting drift rewrites the state; the plan's identity is the record.
      recoverable: false,
      capturePreState: applyPreState,
      scopeTargetOf: dirScope,
      refuseBefore: (p) => planFilePathProblem(p.planFile, [REFRESH_PLAN_NAME]),
      summarize: (p) => planSummaryForPrompt(p, REFRESH_PLAN_NAME),
    },
    "Apply a saved terraform refresh-only plan file (refresh.tfplan) whose SHA-256 matches the approved one: updates the state to match what exists, changes no infrastructure, and refuses a plan that would.",
    z.object(applyShape),
    (p) => terraformApplyPlan(p, REFRESH_PLAN_NAME),
  );

  registerWriteTool(
    "iac_terraform_init",
    {
      mutates: "iac.terraform.init",
      // It writes `.terraform/` and `.terraform.lock.hcl` in the directory and fetches the
      // providers and modules the configuration names; no tool undoes that.
      recoverable: false,
      capturePreState: (p) => Promise.resolve({ workingDirectory: p.workingDirectory }),
      // The directory guard of iac_terraform_plan, unchanged: the same schema and the same scope.
      scopeTargetOf: dirScope,
    },
    "Run terraform init in a directory (-input=false; no -upgrade, -reconfigure, -migrate-state or -backend-config, and no other flag): writes .terraform/ and .terraform.lock.hcl and fetches the providers and modules the configuration names.",
    z.object({ workingDirectory: cliArg }),
    (p) => terraformInit(p.workingDirectory),
  );
}
