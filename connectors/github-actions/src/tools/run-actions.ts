/** Triggering and cancelling a run. */

import { z } from "zod";
import { ghFetch, ghRepoPath } from "../../../../shared/github-rest.ts";
import { mcpJsonResult as jsonResult, requireProcessEnv } from "../../../../shared/mcp-tool-kit.ts";
import { repoSlugArgs, runIdSchema } from "./args.ts";
import type { GithubActionsRegistrars } from "./registrars.ts";

export function registerRunActionTools(kit: GithubActionsRegistrars): void {
  const { registerWriteTool } = kit;

  registerWriteTool(
    "gha_run_trigger",
    {
      mutates: "github_actions.run.trigger",
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "repo", value: `${p.owner}/${p.repo}` }),
    },
    "Dispatch a workflow (workflow_dispatch).",
    repoSlugArgs.extend({
      // '.' and '..' survive encodeURIComponent and the URL parser collapses them out of
      // /actions/workflows/<id>/dispatches, so the POST would land on another endpoint. A
      // refine, so the listed schema is unchanged.
      workflowId: z
        .string()
        .min(1)
        .describe("Numeric workflow id or workflow file name (e.g. ci.yml)")
        .refine((id) => id !== "." && id !== "..", {
          message: "a workflow id or file name is not '.' or '..'",
        }),
      ref: z.string().min(1).optional(),
      inputs: z.record(z.string(), z.string()).optional(),
    }),
    async (parsed) => {
      const token = requireProcessEnv("GITHUB_PAT");
      const encWf = encodeURIComponent(parsed.workflowId);
      const path = `${ghRepoPath(parsed.owner, parsed.repo)}/actions/workflows/${encWf}/dispatches`;
      const ref = parsed.ref ?? "main";
      const res = await ghFetch(token, path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ref,
          inputs: parsed.inputs ?? {},
        }),
      });
      if (!res.ok) {
        throw new Error(`GitHub Actions dispatch ${String(res.status)}: ${res.text.slice(0, 400)}`);
      }
      return jsonResult({
        ok: true,
        owner: parsed.owner,
        repo: parsed.repo,
        workflowId: parsed.workflowId,
      });
    },
  );

  registerWriteTool(
    "gha_run_cancel",
    {
      mutates: "github_actions.run.cancel",
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "repo", value: `${p.owner}/${p.repo}` }),
    },
    "Cancel a workflow run.",
    runIdSchema,
    async (parsed) => {
      const token = requireProcessEnv("GITHUB_PAT");
      const path = `${ghRepoPath(parsed.owner, parsed.repo)}/actions/runs/${String(parsed.runId)}/cancel`;
      const res = await ghFetch(token, path, { method: "POST" });
      if (!res.ok) {
        throw new Error(`GitHub Actions cancel ${String(res.status)}: ${res.text.slice(0, 400)}`);
      }
      return jsonResult({ ok: true, runId: parsed.runId });
    },
  );
}
