/** The argument shapes and request pieces several GitHub tool modules share. */

import { z } from "zod";
import {
  ghQueryPath,
  ghRepoPath,
  isSafeGhSlug,
  isSafeGitRef,
  setGhPaging,
} from "../../../../shared/github-rest.ts";
import { jsonInit } from "../../../../shared/rest-tool-kit.ts";

export { jsonInit };

export const prPath = (p: { owner: string; repo: string; pullNumber: number }): string =>
  `${ghRepoPath(p.owner, p.repo)}/pulls/${String(p.pullNumber)}`;

export const repoSlugArgs = z.object({
  owner: z.string().refine(isSafeGhSlug, "not a valid GitHub owner name"),
  repo: z.string().refine(isSafeGhSlug, "not a valid GitHub repository name"),
});

/** Pulls and issues take one list query: a state filter, paging, newest activity first. */
export const githubStateListSchema = repoSlugArgs.extend({
  state: z.enum(["open", "closed", "all"]).optional(),
  perPage: z.number().int().min(1).max(100).optional(),
  page: z.number().int().min(1).optional(),
});

export const stateListPath =
  (collection: "pulls" | "issues") =>
  (parsed: z.infer<typeof githubStateListSchema>): string =>
    ghQueryPath(`${ghRepoPath(parsed.owner, parsed.repo)}/${collection}`, (q) => {
      q.set("state", parsed.state ?? "open");
      setGhPaging(q, parsed);
      q.set("sort", "updated");
      q.set("direction", "desc");
    });

export const githubPrNumberSchema = repoSlugArgs.extend({
  pullNumber: z.number().int().min(1),
});

/** A ref the model names reaches a URL path, so every one passes `isSafeGitRef` at the schema. */
export const gitRefSchema = z
  .string()
  .min(1)
  .max(255)
  .refine(isSafeGitRef, "not a safe git ref name");

/** The most bytes a file read may load: what one commit may carry. */
export { COMMIT_MAX_COMBINED_BYTES as READ_LIMIT } from "../../../../shared/commit-files.ts";
