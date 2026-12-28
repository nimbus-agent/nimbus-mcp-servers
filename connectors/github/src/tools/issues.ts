/** Issue tools: list, search, read, create and comment. */

import { z } from "zod";
import { ghFetch, ghRepoPath } from "../../../../shared/github-rest.ts";
import {
  mcpJsonResult as jsonResult,
  mcpJsonResultIfOk,
  requireProcessEnv,
} from "../../../../shared/mcp-tool-kit.ts";
import { jsonInit } from "../../../../shared/rest-tool-kit.ts";
import {
  ISSUE_SEARCH_DEFAULT_PER_PAGE,
  ISSUE_SEARCH_MAX_PER_PAGE,
  ISSUE_SEARCH_TEXT_MAX,
  issueSearchFields,
  issueSearchPath,
  projectIssueSearch,
} from "../issue-search.ts";
import type { GithubRegistrars } from "./registrars.ts";
import { githubStateListSchema, repoSlugArgs, stateListPath } from "./rest-args.ts";

export const githubIssueNumberSchema = repoSlugArgs.extend({
  issueNumber: z.number().int().min(1),
});

export const issuePath = (parsed: z.infer<typeof githubIssueNumberSchema>): string =>
  `${ghRepoPath(parsed.owner, parsed.repo)}/issues/${String(parsed.issueNumber)}`;

export function registerIssueTools(kit: GithubRegistrars): void {
  const { reg, registerGithubTool, registerGithubWriteTool } = kit;

  registerGithubTool(
    "github_issue_list",
    "List issues for a repository.",
    githubStateListSchema,
    stateListPath("issues"),
  );

  reg(
    "github_issue_search",
    `Search one repository's issues (never pull requests) for a text, most recently updated first: {total_count, incomplete_results, items:[{number, title, state, html_url, created_at, updated_at, comments, labels:[name]}]}, no issue bodies. text is 1 to ${String(ISSUE_SEARCH_TEXT_MAX)} characters and is always searched as one quoted phrase, so a search qualifier inside it is literal text; a double quote, backslash, control or format character is refused. state is open (default), closed or all; perPage 1 to ${String(ISSUE_SEARCH_MAX_PER_PAGE)} (default ${String(ISSUE_SEARCH_DEFAULT_PER_PAGE)}). Uses GitHub's Search API, whose rate limit is lower and separate.`,
    repoSlugArgs.extend(issueSearchFields),
    async (parsed) => {
      const token = requireProcessEnv("GITHUB_PAT");
      const res = await ghFetch(token, issueSearchPath(parsed));
      if (!res.ok) return mcpJsonResultIfOk("GitHub", res);
      return jsonResult(projectIssueSearch(res.json));
    },
  );

  const githubIssueGetSchema = repoSlugArgs.extend({
    issueNumber: z.number().int().min(1),
  });

  registerGithubTool(
    "github_issue_get",
    "Get a single issue by number.",
    githubIssueGetSchema,
    (parsed) => `${ghRepoPath(parsed.owner, parsed.repo)}/issues/${String(parsed.issueNumber)}`,
  );

  const githubIssueCreateSchema = repoSlugArgs.extend({
    title: z.string().min(1).max(500),
    body: z.string().max(65_000).optional(),
  });

  registerGithubWriteTool(
    "github_issue_create",
    { mutates: "github.issue.create", recoverable: true },
    "Create a new issue in a repository.",
    githubIssueCreateSchema,
    (parsed) => `${ghRepoPath(parsed.owner, parsed.repo)}/issues`,
    (parsed) => jsonInit("POST", { title: parsed.title, body: parsed.body }),
  );

  registerGithubWriteTool(
    "github_issue_comment_create",
    { mutates: "github.issue.comment.create", recoverable: true },
    "Add a comment to an issue or a pull request's conversation (pull requests are issues to GitHub); it posts as the authenticated user and changes nothing else.",
    githubIssueNumberSchema.extend({ body: z.string().min(1).max(65_000) }),
    (parsed) => `${issuePath(parsed)}/comments`,
    (parsed) => jsonInit("POST", { body: parsed.body }),
  );
}
