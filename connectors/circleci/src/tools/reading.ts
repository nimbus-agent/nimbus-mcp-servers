/** Reading pipelines, workflows, jobs and artifacts. */

import { z } from "zod";
import { mcpJsonResult as jsonResult, requireProcessEnv } from "../../../../shared/mcp-tool-kit.ts";
import { CCI_API, circleciFetch, projectJob, projectPathSegments } from "./api.ts";
import { projectSlugSchema } from "./args.ts";
import type { CircleciRegistrars } from "./registrars.ts";

export function registerReadTools(kit: CircleciRegistrars): void {
  const { reg, registerCciTool } = kit;

  registerCciTool(
    "circleci_pipeline_list",
    "List pipelines for a CircleCI project.",
    projectSlugSchema.extend({
      pageToken: z.string().min(1).optional(),
    }),
    (parsed) => {
      const base = `/project/${projectPathSegments(parsed.projectSlug)}/pipeline`;
      const u = new URL(`${CCI_API}${base}`);
      if (parsed.pageToken !== undefined) {
        u.searchParams.set("page-token", parsed.pageToken);
      }
      // Relative to CCI_API, like every other tool here: the fetcher prefixes the base, which
      // already ends in /api/v2, so returning `u.pathname` requested /api/v2/api/v2/….
      return `${base}${u.search}`;
    },
  );

  registerCciTool(
    "circleci_pipeline_get",
    "Get a pipeline by UUID.",
    z.object({ pipelineId: z.uuid() }),
    (parsed) => `/pipeline/${encodeURIComponent(parsed.pipelineId)}`,
  );

  registerCciTool(
    "circleci_workflow_list",
    "List workflows for a pipeline.",
    z.object({ pipelineId: z.uuid() }),
    (parsed) => `/pipeline/${encodeURIComponent(parsed.pipelineId)}/workflow`,
  );

  registerCciTool(
    "circleci_job_list",
    "List jobs for a workflow.",
    z.object({ workflowId: z.uuid() }),
    (parsed) => `/workflow/${encodeURIComponent(parsed.workflowId)}/job`,
  );

  registerCciTool(
    "circleci_job_artifacts",
    "List artifact metadata for a job number under a project.",
    projectSlugSchema.extend({
      jobNumber: z.number().int().min(1),
    }),
    (parsed) =>
      `/project/${projectPathSegments(parsed.projectSlug)}/job/${String(parsed.jobNumber)}/artifacts`,
  );

  reg(
    "circleci_job_get",
    "Get one job under a project by job number: {name, number, status, startedAt, stoppedAt, webUrl, pipelineId}. The before-state of circleci_job_cancel; same arguments.",
    projectSlugSchema.extend({ jobNumber: z.number().int().min(1) }),
    async (parsed) => {
      const token = requireProcessEnv("CIRCLECI_API_TOKEN");
      const res = await circleciFetch(
        token,
        `/project/${projectPathSegments(parsed.projectSlug)}/job/${String(parsed.jobNumber)}`,
      );
      if (!res.ok) {
        throw new Error(`CircleCI ${String(res.status)}: ${res.text.slice(0, 400)}`);
      }
      return jsonResult(projectJob(res.json));
    },
  );
}
