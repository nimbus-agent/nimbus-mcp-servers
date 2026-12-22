/** Repository listing and pull request tools. */

import { z } from "zod";
import type { BitbucketRegistrars } from "./registrars.ts";
import { bbPage, bbResult, LINE_NEEDS_PATH, repoPath } from "./rest.ts";

export function registerPullRequestTools(kit: BitbucketRegistrars): void {
  const { reg, registerWriteTool, repoFullArg } = kit;

  const bitbucketRepoListSchema = z.object({
    pagelen: z.number().int().min(1).max(100).optional(),
    page: z
      .string()
      .max(2000)
      .optional()
      .describe("Opaque page URL or token from a prior next link"),
  });

  reg(
    "bitbucket_repo_list",
    "List repositories where the authenticated user is a member.",
    bitbucketRepoListSchema,
    async (parsed) =>
      bbPage(parsed.page, () => {
        const qs = new URLSearchParams();
        qs.set("role", "member");
        qs.set("pagelen", String(parsed.pagelen ?? 30));
        return `/repositories?${qs.toString()}`;
      }),
  );

  const bitbucketPrListSchema = repoFullArg.extend({
    state: z.enum(["OPEN", "MERGED", "DECLINED", "SUPERSEDED"]).optional(),
    pagelen: z.number().int().min(1).max(100).optional(),
    page: z.string().max(2000).optional().describe("Opaque next URL from a prior response"),
  });

  reg(
    "bitbucket_pr_list",
    "List pull requests for a repository.",
    bitbucketPrListSchema,
    async (parsed) =>
      bbPage(parsed.page, () => {
        const base = `${repoPath(parsed.repoFull)}/pullrequests`;
        const qs = new URLSearchParams();
        qs.set("pagelen", String(parsed.pagelen ?? 30));
        qs.set("sort", "-updated_on");
        if (parsed.state !== undefined) {
          qs.set("q", `state="${parsed.state}"`);
        }
        return `${base}?${qs.toString()}`;
      }),
  );

  const bitbucketPrGetSchema = repoFullArg.extend({
    pullRequestId: z.number().int().min(1),
  });

  reg(
    "bitbucket_pr_get",
    "Get a single pull request by numeric id.",
    bitbucketPrGetSchema,
    async (parsed) =>
      bbResult(`${repoPath(parsed.repoFull)}/pullrequests/${String(parsed.pullRequestId)}`),
  );

  const bitbucketPrMergeSchema = repoFullArg.extend({
    pullRequestId: z.number().int().min(1),
    mergeStrategy: z.enum(["merge_commit", "squash", "fast_forward"]).optional(),
    message: z.string().max(32_768).optional(),
  });

  registerWriteTool(
    "bitbucket_pr_merge",
    {
      mutates: "bitbucket.pr.merge",
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "repo", value: p.repoFull }),
    },
    "Merge a pull request.",
    bitbucketPrMergeSchema,
    async (parsed) => {
      const path = `${repoPath(parsed.repoFull)}/pullrequests/${String(parsed.pullRequestId)}/merge`;
      const body: Record<string, unknown> = { type: "pullrequest" };
      if (parsed.mergeStrategy !== undefined) {
        body["merge_strategy"] = parsed.mergeStrategy;
      }
      if (parsed.message !== undefined) {
        body["message"] = parsed.message;
      }
      return bbResult(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    },
  );

  const bitbucketPrCommentCreateSchema = repoFullArg.extend({
    pullRequestId: z.number().int().min(1),
    body: z.string().min(1).max(32_768),
    path: z.string().min(1).max(4096).optional(),
    line: z.number().int().min(1).optional(),
  });

  registerWriteTool(
    "bitbucket_pr_comment_create",
    {
      mutates: "bitbucket.pr.comment.create",
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "repo", value: p.repoFull }),
      // Standalone only, before scope and the consent prompt: a human is not asked to approve a
      // call that must fail. Gateway mode never calls it, so the handler checks the same rule.
      refuseBefore: (p) =>
        p.line !== undefined && p.path === undefined ? LINE_NEEDS_PATH : undefined,
    },
    "Post a comment on a pull request; inline on a file (and line) when path is given.",
    bitbucketPrCommentCreateSchema,
    async (parsed) => {
      if (parsed.line !== undefined && parsed.path === undefined) {
        throw new Error(LINE_NEEDS_PATH);
      }
      const path = `${repoPath(parsed.repoFull)}/pullrequests/${String(parsed.pullRequestId)}/comments`;
      const body: Record<string, unknown> = { content: { raw: parsed.body } };
      if (parsed.path !== undefined) {
        body["inline"] =
          parsed.line === undefined
            ? { path: parsed.path }
            : { path: parsed.path, to: parsed.line };
      }
      return bbResult(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    },
  );
}
