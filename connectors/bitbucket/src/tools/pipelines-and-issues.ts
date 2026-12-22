/** Pipeline and issue read tools. */

import { z } from "zod";
import type { BitbucketRegistrars } from "./registrars.ts";
import { bbPage, bbResult, repoPath } from "./rest.ts";

export function registerPipelineAndIssueTools(kit: BitbucketRegistrars): void {
  const { reg, repoFullArg } = kit;

  const bitbucketRepoPagedSchema = repoFullArg.extend({
    pagelen: z.number().int().min(1).max(100).optional(),
    page: z.string().max(2000).optional(),
  });

  reg(
    "bitbucket_pipeline_list",
    "List Pipelines runs for a repository.",
    bitbucketRepoPagedSchema,
    async (parsed) =>
      bbPage(parsed.page, () => {
        const base = `${repoPath(parsed.repoFull)}/pipelines/`;
        const qs = new URLSearchParams();
        qs.set("pagelen", String(parsed.pagelen ?? 30));
        return `${base}?${qs.toString()}`;
      }),
  );

  const bitbucketPipelineGetSchema = repoFullArg.extend({
    pipelineUuid: z.string().min(8).max(128),
  });

  reg(
    "bitbucket_pipeline_get",
    "Get a single pipeline run by UUID.",
    bitbucketPipelineGetSchema,
    async (parsed) => {
      const base = repoPath(parsed.repoFull);
      const encUuid = encodeURIComponent(parsed.pipelineUuid);
      return bbResult(`${base}/pipelines/${encUuid}`);
    },
  );

  reg(
    "bitbucket_issue_list",
    "List issues for a repository (issue tracker must be enabled).",
    bitbucketRepoPagedSchema,
    async (parsed) =>
      bbPage(parsed.page, () => {
        const base = `${repoPath(parsed.repoFull)}/issues`;
        const qs = new URLSearchParams();
        qs.set("pagelen", String(parsed.pagelen ?? 30));
        return `${base}?${qs.toString()}`;
      }),
  );
}
