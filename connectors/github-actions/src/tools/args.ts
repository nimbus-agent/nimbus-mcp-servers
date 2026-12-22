/** The repository and run arguments the Actions tools share. */

import { z } from "zod";
import { isSafeGhSlug } from "../../../../shared/github-rest.ts";

export const repoSlugArgs = z.object({
  owner: z.string().refine(isSafeGhSlug, "not a valid GitHub owner name"),
  repo: z.string().refine(isSafeGhSlug, "not a valid GitHub repository name"),
});

export const runIdSchema = repoSlugArgs.extend({
  runId: z.number().int().min(1),
});
