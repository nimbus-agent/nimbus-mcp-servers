/** Project listing tools. */

import { z } from "zod";
import type { GitlabRegistrars } from "./registrars.ts";
import { listUrl, setPaging } from "./rest.ts";

const gitlabProjectListSchema = z.object({
  perPage: z.number().int().min(1).max(100).optional(),
  page: z.number().int().min(1).optional(),
});

export function registerProjectTools(kit: GitlabRegistrars): void {
  const { registerGitlabTool } = kit;

  registerGitlabTool(
    "gitlab_project_list",
    "List projects visible to the authenticated user (membership).",
    gitlabProjectListSchema,
    (parsed) =>
      listUrl("/projects", (q) => {
        q.set("membership", "true");
        q.set("order_by", "last_activity_at");
        q.set("sort", "desc");
        setPaging(q, parsed);
      }),
  );
}
