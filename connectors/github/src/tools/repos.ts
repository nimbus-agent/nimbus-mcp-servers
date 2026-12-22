/** Repository listing and metadata tools. */

import { z } from "zod";
import { ghQueryPath, ghRepoPath, setGhPaging } from "../../../../shared/github-rest.ts";
import type { GithubRegistrars } from "./registrars.ts";
import { repoSlugArgs } from "./rest-args.ts";

const githubRepoListSchema = z.object({
  perPage: z.number().int().min(1).max(100).optional(),
  page: z.number().int().min(1).optional(),
});

export function registerRepoTools(kit: GithubRegistrars): void {
  const { registerGithubTool } = kit;

  registerGithubTool(
    "github_repo_list",
    "List repositories for the authenticated user (affiliation: owner, collaborator, organization_member).",
    githubRepoListSchema,
    (parsed) =>
      ghQueryPath("/user/repos", (q) => {
        setGhPaging(q, parsed);
        q.set("sort", "updated");
        q.set("affiliation", "owner,collaborator,organization_member");
      }),
  );

  registerGithubTool(
    "github_repo_get",
    "Get repository metadata (owner/repo).",
    repoSlugArgs,
    (parsed) => ghRepoPath(parsed.owner, parsed.repo),
  );
}
