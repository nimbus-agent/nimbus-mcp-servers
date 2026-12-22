/** Issue tools: list, read, create and comment. */

import { z } from "zod";
import {
  assigneeIdSchema,
  gitlabIssueGetSchema,
  issuePath,
  jsonBody,
  labelSchema,
  noteBodySchema,
  projectPathArg,
} from "./args.ts";
import type { GitlabRegistrars } from "./registrars.ts";
import { stateListUrl } from "./rest.ts";

export function registerIssueTools(kit: GitlabRegistrars): void {
  const { registerGitlabTool } = kit;

  const gitlabIssueListSchema = projectPathArg.extend({
    state: z.enum(["opened", "closed", "all"]).optional(),
    perPage: z.number().int().min(1).max(100).optional(),
    page: z.number().int().min(1).optional(),
  });

  registerGitlabTool(
    "gitlab_issue_list",
    "List issues for a project.",
    gitlabIssueListSchema,
    stateListUrl("issues"),
  );

  registerGitlabTool(
    "gitlab_issue_get",
    "Get a single issue by IID.",
    gitlabIssueGetSchema,
    (parsed) =>
      `/projects/${encodeURIComponent(parsed.projectPath)}/issues/${String(parsed.issueIid)}`,
  );
}

export function registerIssueCreationTools(kit: GitlabRegistrars): void {
  const { registerGitlabWriteTool } = kit;

  registerGitlabWriteTool(
    "gitlab_issue_create",
    { mutates: "gitlab.issue.create", recoverable: true },
    "Create a new issue in a project, optionally with labels and assignees.",
    projectPathArg.extend({
      title: z.string().min(1).max(255),
      description: z.string().max(65_000).optional(),
      labels: z.array(labelSchema).max(50).optional(),
      assigneeIds: z.array(assigneeIdSchema).max(20).optional(),
    }),
    (parsed) => `/projects/${encodeURIComponent(parsed.projectPath)}/issues`,
    (parsed) =>
      jsonBody("POST", {
        title: parsed.title,
        description: parsed.description,
        labels: parsed.labels?.join(","),
        assignee_ids: parsed.assigneeIds,
      }),
  );

  registerGitlabWriteTool(
    "gitlab_issue_note_create",
    { mutates: "gitlab.issue.note.create", recoverable: true },
    "Add a comment (note) to an issue; it posts as the authenticated user and changes nothing else.",
    gitlabIssueGetSchema.extend({ body: noteBodySchema }),
    (parsed) => `${issuePath(parsed)}/notes`,
    (parsed) => jsonBody("POST", { body: parsed.body }),
  );
}
