/** Submitting a pull request review. */

import { z } from "zod";
import { commitFilePathSchema } from "../../../../shared/commit-files.ts";
import { ghFetch, ghRepoPath } from "../../../../shared/github-rest.ts";
import { requireProcessEnv } from "../../../../shared/mcp-tool-kit.ts";
import type { GithubRegistrars } from "./registrars.ts";
import { githubPrNumberSchema, jsonInit } from "./rest-args.ts";

export function registerPullRequestReviewTools(kit: GithubRegistrars): void {
  const { registerGithubWriteTool } = kit;

  const reviewPrPath = (p: { owner: string; repo: string; pullNumber: number }): string =>
    `${ghRepoPath(p.owner, p.repo)}/pulls/${String(p.pullNumber)}`;

  /** One inline comment of a review, on the diff's lines. `startLine` makes it a multi-line range. */
  const reviewCommentSchema = z.object({
    path: commitFilePathSchema,
    line: z.number().int().min(1),
    side: z.enum(["LEFT", "RIGHT"]).optional(),
    startLine: z.number().int().min(1).optional(),
    body: z.string().min(1).max(65_000),
  });

  const githubPrReviewCreateSchema = githubPrNumberSchema.extend({
    // GitHub requires a body for both COMMENT and REQUEST_CHANGES.
    body: z.string().min(1).max(65_000),
    // APPROVE is not in the enum: an approval can satisfy branch protection.
    event: z.enum(["COMMENT", "REQUEST_CHANGES"], {
      error:
        "event is COMMENT or REQUEST_CHANGES: an APPROVE review is never sent, because an approval can satisfy branch protection",
    }),
    comments: z.array(reviewCommentSchema).max(50).optional(),
    // Pins the review to the head the owner approved; GitHub's `commit_id`.
    commitId: z
      .string()
      .regex(/^[0-9a-f]{40}$/i, "commitId is a full 40-character hex commit sha")
      .optional(),
  });

  /** A range whose start is not above its end is certain to be refused: shared by refuseBefore and the handler. */
  const reviewProblem = (p: {
    comments?: readonly { line: number; startLine?: number | undefined }[] | undefined;
  }): string | undefined => {
    const i = (p.comments ?? []).findIndex(
      (c) => c.startLine !== undefined && c.startLine >= c.line,
    );
    return i === -1 ? undefined : `comments[${String(i)}]: startLine must be lower than line`;
  };

  registerGithubWriteTool(
    "github_pr_review_create",
    {
      mutates: "github.pr.review.create",
      // A submitted review cannot be deleted through the API (only a pending one can), and a
      // COMMENT review cannot be dismissed, so the pull request's head and state are recorded first.
      recoverable: false,
      capturePreState: async (parsed) => {
        const token = requireProcessEnv("GITHUB_PAT");
        const res = await ghFetch(token, reviewPrPath(parsed));
        const pr = res.json as { state?: unknown; head?: { sha?: unknown } } | null;
        if (!res.ok || pr === null) return { resolved: false, status: res.status };
        return { state: pr.state, headSha: pr.head?.sha };
      },
      refuseBefore: reviewProblem,
    },
    "Submit a review on a pull request: a body, an event, and optional inline comments on the diff (path, line, optional side LEFT or RIGHT, and startLine for a multi-line range). event is COMMENT or REQUEST_CHANGES; REQUEST_CHANGES blocks merging under a branch protection that requires reviews until it is dismissed. It never approves: APPROVE is refused. commitId (a full 40-hex sha, sent as commit_id) pins the review to that commit; without it the review lands on the pull request's current head commit. A submitted review cannot be deleted.",
    githubPrReviewCreateSchema,
    (parsed) => `${reviewPrPath(parsed)}/reviews`,
    (parsed) => {
      const problem = reviewProblem(parsed);
      if (problem !== undefined) throw new Error(problem);
      return jsonInit("POST", {
        body: parsed.body,
        event: parsed.event,
        ...(parsed.commitId === undefined ? {} : { commit_id: parsed.commitId }),
        ...(parsed.comments === undefined
          ? {}
          : {
              comments: parsed.comments.map((c) => ({
                path: c.path,
                line: c.line,
                ...(c.side === undefined ? {} : { side: c.side }),
                ...(c.startLine === undefined ? {} : { start_line: c.startLine }),
                body: c.body,
              })),
            }),
      });
    },
  );
}
