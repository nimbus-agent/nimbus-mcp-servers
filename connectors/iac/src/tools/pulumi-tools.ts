/** Pulumi preview, and the refused Pulumi up. */

import { z } from "zod";
import { cliArg } from "../../../../shared/cli-json-kit.ts";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import { runCliOkThrowing } from "../../../../shared/run-cli-json.ts";
import type { IacRegistrars } from "./registrars.ts";

const PULUMI_UP_REFUSAL =
  "iac_pulumi_up is refused: Pulumi saved update plans are documented as experimental, so no plan-bound apply exists (OR-W34-2)";

export function registerPulumiTools(kit: IacRegistrars): void {
  const { dirScope, reg, registerWriteTool } = kit;

  reg(
    "iac_pulumi_preview",
    "Run pulumi preview in a stack directory.",
    z.object({ workingDirectory: cliArg }),
    async (p) => {
      await runCliOkThrowing(
        ["pulumi", "preview", "--cwd", p.workingDirectory, "--non-interactive"],
        { ...process.env },
      );
      return jsonResult({ ok: true });
    },
  );

  registerWriteTool(
    "iac_pulumi_up",
    {
      mutates: "iac.pulumi.up",
      // An apply changes real infrastructure, so the flag says it cannot be undone. The tool is
      // refused before every run, so the capture never executes; it records the directory anyway.
      recoverable: false,
      capturePreState: (p) => Promise.resolve({ workingDirectory: p.workingDirectory }),
      scopeTargetOf: dirScope,
      refuseBefore: () => PULUMI_UP_REFUSAL,
    },
    "Refused: no plan-bound Pulumi apply exists. Kept registered so the refusal names its reason.",
    z.object({ workingDirectory: cliArg }),
    // Pulumi's saved update plans are experimental, so there is nothing the owner could approve
    // that an apply is then bound to. Refused on every door, spawning nothing.
    () => Promise.reject(new Error(PULUMI_UP_REFUSAL)),
  );
}
