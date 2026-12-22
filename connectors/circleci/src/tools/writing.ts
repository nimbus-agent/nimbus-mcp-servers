/** Triggering a pipeline and cancelling a job. */

import { z } from "zod";
import { mcpJsonResult as jsonResult, requireProcessEnv } from "../../../../shared/mcp-tool-kit.ts";
import { circleciFetch, projectPathSegments } from "./api.ts";
import { projectSlugSchema } from "./args.ts";
import type { CircleciRegistrars } from "./registrars.ts";

export function registerWriteTools(kit: CircleciRegistrars): void {
  const { registerWriteTool } = kit;

  registerWriteTool(
    "circleci_pipeline_trigger",
    {
      mutates: "circleci.pipeline.trigger",
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "project", value: p.projectSlug }),
    },
    "Trigger a new pipeline on a branch (or tag).",
    projectSlugSchema.extend({
      branch: z.string().min(1).optional(),
      tag: z.string().min(1).optional(),
      parameters: z.record(z.string(), z.string()).optional(),
    }),
    async (parsed) => {
      const token = requireProcessEnv("CIRCLECI_API_TOKEN");
      const path = `/project/${projectPathSegments(parsed.projectSlug)}/pipeline`;
      const body: Record<string, unknown> = {};
      if (parsed.tag !== undefined && parsed.tag !== "") {
        body["tag"] = parsed.tag;
      } else {
        body["branch"] = parsed.branch ?? "main";
      }
      if (parsed.parameters !== undefined && Object.keys(parsed.parameters).length > 0) {
        body["parameters"] = parsed.parameters;
      }
      const res = await circleciFetch(token, path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        throw new Error(`CircleCI trigger ${String(res.status)}: ${res.text.slice(0, 400)}`);
      }
      return jsonResult(res.json ?? { ok: true, raw: res.text });
    },
  );

  registerWriteTool(
    "circleci_job_cancel",
    {
      mutates: "circleci.job.cancel",
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "project", value: p.projectSlug }),
    },
    "Cancel a running job by project slug and job number.",
    projectSlugSchema.extend({
      jobNumber: z.number().int().min(1),
    }),
    async (parsed) => {
      const token = requireProcessEnv("CIRCLECI_API_TOKEN");
      const path = `/project/${projectPathSegments(parsed.projectSlug)}/job/${String(parsed.jobNumber)}/cancel`;
      const res = await circleciFetch(token, path, { method: "POST" });
      if (!res.ok) {
        throw new Error(`CircleCI job cancel ${String(res.status)}: ${res.text.slice(0, 400)}`);
      }
      return jsonResult(res.json ?? { ok: true });
    },
  );
}
