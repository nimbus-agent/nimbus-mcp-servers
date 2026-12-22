/** GitHub Actions workflow run tools. */

import { z } from "zod";
import { ghQueryPath, ghRepoPath, setGhPaging } from "../../../../shared/github-rest.ts";
import type { GithubRegistrars } from "./registrars.ts";
import { repoSlugArgs } from "./rest-args.ts";

export function registerCiRunTools(kit: GithubRegistrars): void {
  const { registerGithubTool } = kit;

  const githubCiRunsSchema = repoSlugArgs.extend({
    perPage: z.number().int().min(1).max(100).optional(),
    page: z.number().int().min(1).optional(),
  });

  registerGithubTool(
    "github_ci_runs",
    "List GitHub Actions workflow runs for a repository.",
    githubCiRunsSchema,
    (parsed) =>
      ghQueryPath(`${ghRepoPath(parsed.owner, parsed.repo)}/actions/runs`, (q) => {
        setGhPaging(q, parsed);
      }),
  );

  const githubCiRunGetSchema = repoSlugArgs.extend({
    runId: z.number().int().min(1),
  });

  registerGithubTool(
    "github_ci_run_get",
    "Get a single workflow run including jobs URL reference.",
    githubCiRunGetSchema,
    (parsed) => `${ghRepoPath(parsed.owner, parsed.repo)}/actions/runs/${String(parsed.runId)}`,
  );
}
