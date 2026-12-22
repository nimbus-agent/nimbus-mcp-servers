/** Pull request tools: read, merge, close, open and edit. */

import { z } from "zod";
import { ghFetch, ghRepoPath } from "../../../../shared/github-rest.ts";
import { mcpJsonResultIfOk, requireProcessEnv } from "../../../../shared/mcp-tool-kit.ts";
import type { GithubRegistrars } from "./registrars.ts";
import {
  githubPrNumberSchema,
  githubStateListSchema,
  jsonInit,
  repoSlugArgs,
  stateListPath,
} from "./rest-args.ts";

export function registerPullRequestTools(kit: GithubRegistrars): void {
  const { registerGithubTool, registerGithubWriteTool, registerWriteTool, repoScope } = kit;

  registerGithubTool(
    "github_pr_list",
    "List pull requests for a repository.",
    githubStateListSchema,
    stateListPath("pulls"),
  );

  registerGithubTool(
    "github_pr_get",
    "Get a single pull request by number.",
    githubPrNumberSchema,
    (parsed) => `${ghRepoPath(parsed.owner, parsed.repo)}/pulls/${String(parsed.pullNumber)}`,
  );

  const githubPrMergeSchema = repoSlugArgs.extend({
    pullNumber: z.number().int().min(1),
    mergeMethod: z.enum(["merge", "squash", "rebase"]).optional(),
    commitTitle: z.string().max(500).optional(),
    // Lowercase hex only: the sha is sent as given and compared by GitHub, and the preview shows it.
    sha: z
      .string()
      .regex(/^[0-9a-f]{40}$/, "a full 40-character lowercase hex commit sha")
      .optional(),
  });

  registerWriteTool(
    "github_pr_merge",
    { mutates: "github.pr.merge", recoverable: true, scopeTargetOf: repoScope },
    "Merge a pull request. If sha (40 lowercase hex) is given it is sent as the API's sha parameter, the head SHA the pull request must match, and GitHub refuses the merge with a 409 when the head has moved (https://docs.github.com/en/rest/pulls/pulls#merge-a-pull-request).",
    githubPrMergeSchema,
    async (parsed) => {
      const token = requireProcessEnv("GITHUB_PAT");
      const body: Record<string, string> = {};
      if (parsed.mergeMethod !== undefined) {
        body["merge_method"] = parsed.mergeMethod;
      }
      if (parsed.commitTitle !== undefined && parsed.commitTitle !== "") {
        body["commit_title"] = parsed.commitTitle;
      }
      if (parsed.sha !== undefined) {
        body["sha"] = parsed.sha;
      }
      const res = await ghFetch(
        token,
        `${ghRepoPath(parsed.owner, parsed.repo)}/pulls/${String(parsed.pullNumber)}/merge`,
        jsonInit("PUT", body),
      );
      // The merge endpoint documents 409 as "Conflict if sha was provided and pull request head did
      // not match". Without a sha a 409 is not that, so it keeps the generic error.
      if (res.status === 409 && parsed.sha !== undefined) {
        throw new Error(
          `GitHub 409: the pull request head is no longer the approved ${parsed.sha}; nothing was merged. GitHub said: ${res.text.slice(0, 200)}`,
        );
      }
      return mcpJsonResultIfOk("GitHub", res);
    },
  );

  registerGithubWriteTool(
    "github_pr_close",
    { mutates: "github.pr.close", recoverable: true },
    "Close a pull request without merging.",
    githubPrNumberSchema,
    (parsed) => `${ghRepoPath(parsed.owner, parsed.repo)}/pulls/${String(parsed.pullNumber)}`,
    () => jsonInit("PATCH", { state: "closed" }),
  );
}

export function registerPullRequestAuthoringTools(kit: GithubRegistrars): void {
  const { registerGithubWriteTool } = kit;

  const githubPrCreateSchema = repoSlugArgs.extend({
    head: z.string().min(1).max(255),
    base: z.string().min(1).max(255),
    title: z.string().min(1).max(256),
    body: z.string().max(65_000).optional(),
    draft: z.boolean().optional(),
  });

  registerGithubWriteTool(
    "github_pr_create",
    { mutates: "github.pr.create", recoverable: true },
    "Open a pull request from head (a branch, or user:branch for a fork) into base. Title and body are sent exactly as given.",
    githubPrCreateSchema,
    (parsed) => `${ghRepoPath(parsed.owner, parsed.repo)}/pulls`,
    (parsed) =>
      jsonInit("POST", {
        head: parsed.head,
        base: parsed.base,
        title: parsed.title,
        ...(parsed.body === undefined ? {} : { body: parsed.body }),
        ...(parsed.draft === undefined ? {} : { draft: parsed.draft }),
      }),
  );

  // A plain object, not a `.refine()`d one: the registrar passes `.shape` as the MCP inputSchema and a
  // refined object has none. The at-least-one check is the handler's.
  const githubPrUpdateSchema = githubPrNumberSchema.extend({
    title: z.string().min(1).max(256).optional(),
    body: z.string().max(65_000).optional(),
    base: z.string().min(1).max(255).optional(),
  });

  const prPath = (parsed: { owner: string; repo: string; pullNumber: number }): string =>
    `${ghRepoPath(parsed.owner, parsed.repo)}/pulls/${String(parsed.pullNumber)}`;

  registerGithubWriteTool(
    "github_pr_update",
    {
      mutates: "github.pr.update",
      // An edit overwrites text; its inverse needs the old text, so capture it first.
      recoverable: false,
      capturePreState: async (parsed) => {
        const token = requireProcessEnv("GITHUB_PAT");
        const res = await ghFetch(token, prPath(parsed));
        const pr = res.json as { title?: unknown; body?: unknown; base?: { ref?: unknown } } | null;
        if (!res.ok || pr === null) return { resolved: false, status: res.status };
        return { title: pr.title, body: pr.body, base: pr.base?.ref };
      },
    },
    "Edit a pull request's title, body or base branch (at least one). It never opens, closes or merges it.",
    githubPrUpdateSchema,
    prPath,
    (parsed) => {
      if (parsed.title === undefined && parsed.body === undefined && parsed.base === undefined) {
        throw new Error("github_pr_update needs at least one of title, body, base");
      }
      return jsonInit("PATCH", {
        ...(parsed.title === undefined ? {} : { title: parsed.title }),
        ...(parsed.body === undefined ? {} : { body: parsed.body }),
        ...(parsed.base === undefined ? {} : { base: parsed.base }),
      });
    },
  );
}
