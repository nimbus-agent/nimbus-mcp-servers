import type { ConsentServer } from "../../../shared/consent-kit.ts";
import { registerBranchTools } from "./tools/branches.ts";
import { registerCommitTools } from "./tools/commit.ts";
import { registerFileTools } from "./tools/files.ts";
import { registerIssueAssigneeTools } from "./tools/issue-assignees.ts";
import { registerIssueEditTools, registerIssueLabelTools } from "./tools/issue-changes.ts";
import { registerIssueCreationTools, registerIssueTools } from "./tools/issues.ts";
import {
  registerMergeRequestAuthoringTools,
  registerMergeRequestNoteTools,
  registerMergeRequestTools,
} from "./tools/merge-requests.ts";
import { registerPipelineTools } from "./tools/pipelines.ts";
import { registerProjectTools } from "./tools/projects.ts";
import { createGitlabRegistrars } from "./tools/registrars.ts";

/** Tool names exposed by this connector — for contract/introspection tests. */
export const GITLAB_TOOL_NAMES = [
  "gitlab_project_list",
  "gitlab_mr_list",
  "gitlab_mr_get",
  "gitlab_mr_merge",
  "gitlab_issue_list",
  "gitlab_issue_get",
  "gitlab_issue_create",
  "gitlab_issue_note_create",
  "gitlab_mr_note_create",
  "gitlab_issue_labels_add",
  "gitlab_issue_labels_remove",
  "gitlab_issue_assignees_add",
  "gitlab_issue_assignees_remove",
  "gitlab_issue_state_set",
  "gitlab_issue_update",
  "gitlab_branch_create",
  "gitlab_mr_create",
  "gitlab_mr_update",
  "gitlab_pipeline_list",
  "gitlab_pipeline_get",
  "gitlab_pipeline_jobs_get",
  "gitlab_job_trace",
  "gitlab_job_log_tail",
  "gitlab_pipeline_retry",
  "gitlab_pipeline_cancel",
  "gitlab_files_get",
  "gitlab_commit_prepare",
  "gitlab_commit_create",
] as const;

export function registerGitlabTools(
  server: ConsentServer & { tool: (...args: never) => unknown },
): void {
  const kit = createGitlabRegistrars(server);
  registerProjectTools(kit);
  registerMergeRequestTools(kit);
  registerIssueTools(kit);
  registerIssueCreationTools(kit);
  registerMergeRequestNoteTools(kit);
  registerIssueLabelTools(kit);
  registerIssueAssigneeTools(kit);
  registerIssueEditTools(kit);
  registerBranchTools(kit);
  registerMergeRequestAuthoringTools(kit);
  registerPipelineTools(kit);
  registerFileTools(kit);
  registerCommitTools(kit);
}
