/** Pipeline and CI job tools: list, read, job logs, retry and cancel. */

import { z } from "zod";
import { guardedFetch } from "../../../../shared/guarded-fetch.ts";
import {
  mcpJsonResult as jsonResult,
  mcpJsonResultIfOk,
  requireProcessEnv,
} from "../../../../shared/mcp-tool-kit.ts";
import { projectPathArg } from "./args.ts";
import type { GitlabRegistrars } from "./registrars.ts";
import { apiBase, glFetch, listUrl, setPaging } from "./rest.ts";

/** A CI job's whole plain-text trace; throws, quoting GitLab, on a non-ok status. */
async function fetchJobTrace(parsed: {
  readonly projectPath: string;
  readonly jobId: number;
}): Promise<string> {
  const token = requireProcessEnv("GITLAB_PAT");
  const enc = encodeURIComponent(parsed.projectPath);
  const url = `${apiBase()}/projects/${enc}/jobs/${String(parsed.jobId)}/trace`;
  const res = await guardedFetch(
    "GitLab",
    url,
    { headers: { "PRIVATE-TOKEN": token } },
    { requireSecureBase: false },
  );
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`GitLab ${String(res.status)}: ${text.slice(0, 300)}`);
  }
  return text;
}

export function registerPipelineTools(kit: GitlabRegistrars): void {
  const { reg, registerGitlabTool, registerWriteTool } = kit;

  const gitlabPipelineListSchema = projectPathArg.extend({
    ref: z.string().max(500).optional(),
    status: z.string().max(64).optional(),
    perPage: z.number().int().min(1).max(100).optional(),
    page: z.number().int().min(1).optional(),
  });

  registerGitlabTool(
    "gitlab_pipeline_list",
    "List CI pipelines for a project.",
    gitlabPipelineListSchema,
    (parsed) =>
      listUrl(`/projects/${encodeURIComponent(parsed.projectPath)}/pipelines`, (q) => {
        setPaging(q, parsed);
        if (parsed.ref !== undefined) {
          q.set("ref", parsed.ref);
        }
        if (parsed.status !== undefined) {
          q.set("status", parsed.status);
        }
      }),
  );

  const gitlabPipelineGetSchema = projectPathArg.extend({
    pipelineId: z.number().int().min(1),
  });

  registerGitlabTool(
    "gitlab_pipeline_get",
    "Get a single pipeline by id.",
    gitlabPipelineGetSchema,
    (parsed) =>
      `/projects/${encodeURIComponent(parsed.projectPath)}/pipelines/${String(parsed.pipelineId)}`,
  );

  registerGitlabTool(
    "gitlab_pipeline_jobs_get",
    "List jobs for a CI pipeline (by pipeline id).",
    gitlabPipelineGetSchema,
    (parsed) =>
      `/projects/${encodeURIComponent(parsed.projectPath)}/pipelines/${String(parsed.pipelineId)}/jobs`,
  );

  const gitlabJobTraceSchema = projectPathArg.extend({
    jobId: z.number().int().min(1),
  });

  reg(
    "gitlab_job_trace",
    "Download plain-text trace for a CI job (by job id).",
    gitlabJobTraceSchema,
    async (parsed) => jsonResult({ trace: await fetchJobTrace(parsed) }),
  );

  reg(
    "gitlab_job_log_tail",
    "Download job trace text, optionally keeping only the last N characters (tail).",
    gitlabJobTraceSchema.extend({
      maxChars: z.number().int().min(1000).max(500_000).optional(),
    }),
    async (parsed) => {
      const text = await fetchJobTrace(parsed);
      const max = parsed.maxChars ?? 64_000;
      const tail = text.length > max ? text.slice(-max) : text;
      return jsonResult({
        jobId: parsed.jobId,
        truncated: text.length > max,
        totalChars: text.length,
        trace: tail,
      });
    },
  );

  /**
   * Retry and cancel are one POST on a pipeline, differing only in its last path segment — which
   * the failure message names — so they share everything but their name, action type and text.
   */
  function registerPipelineActionTool(
    name: string,
    mutates: string,
    description: string,
    action: "retry" | "cancel",
  ): void {
    registerWriteTool(
      name,
      {
        mutates,
        recoverable: true,
        scopeTargetOf: (p) => ({ kind: "repo", value: p.projectPath }),
      },
      description,
      gitlabPipelineGetSchema,
      async (parsed) => {
        const token = requireProcessEnv("GITLAB_PAT");
        const enc = encodeURIComponent(parsed.projectPath);
        const path = `/projects/${enc}/pipelines/${String(parsed.pipelineId)}/${action}`;
        const res = await glFetch(token, path, { method: "POST" });
        if (!res.ok) {
          throw new Error(
            `GitLab pipeline ${action} ${String(res.status)}: ${res.text.slice(0, 400)}`,
          );
        }
        return mcpJsonResultIfOk("GitLab", res);
      },
    );
  }

  registerPipelineActionTool(
    "gitlab_pipeline_retry",
    "gitlab.pipeline.retry",
    "Retry failed jobs in a pipeline.",
    "retry",
  );

  registerPipelineActionTool(
    "gitlab_pipeline_cancel",
    "gitlab.pipeline.cancel",
    "Cancel a pipeline.",
    "cancel",
  );
}
