import type { ConsentServer } from "../../../shared/consent-kit.ts";
import { registerCiRunTools } from "./tools/ci-runs.ts";
import { registerCommitTools } from "./tools/commit.ts";
import { registerFileTools } from "./tools/files.ts";
import { registerIssueChangeTools } from "./tools/issue-changes.ts";
import { registerIssueTools } from "./tools/issues.ts";
import { registerPullRequestReviewTools } from "./tools/pull-request-reviews.ts";
import {
  registerPullRequestAuthoringTools,
  registerPullRequestTools,
} from "./tools/pull-requests.ts";
import { registerRefTools, registerTagTools } from "./tools/refs.ts";
import { createGithubRegistrars } from "./tools/registrars.ts";
import { registerRepoTools } from "./tools/repos.ts";

/** Tool names exposed by this connector — for contract/introspection tests. */
export const GITHUB_TOOL_NAMES = [
  "github_repo_list",
  "github_repo_get",
  "github_pr_list",
  "github_pr_get",
  "github_pr_merge",
  "github_pr_close",
  "github_issue_list",
  "github_issue_search",
  "github_issue_get",
  "github_issue_create",
  "github_issue_comment_create",
  "github_issue_labels_add",
  "github_issue_assignees_add",
  "github_issue_state_set",
  "github_issue_labels_remove",
  "github_issue_assignees_remove",
  "github_issue_update",
  "github_pr_review_create",
  "github_ci_runs",
  "github_ci_run_get",
  "github_branch_delete",
  "github_ref_get",
  "github_commit_get",
  "github_branch_create",
  "github_pr_create",
  "github_pr_update",
  "github_tag_create",
  "github_commit_push",
  "github_files_get",
  "github_commit_prepare",
  "github_file_commit",
] as const;

export function registerGithubTools(
  server: ConsentServer & { tool: (...args: never) => unknown },
): void {
  const kit = createGithubRegistrars(server);
  registerRepoTools(kit);
  registerPullRequestTools(kit);
  registerIssueTools(kit);
  registerIssueChangeTools(kit);
  registerPullRequestReviewTools(kit);
  registerCiRunTools(kit);
  registerRefTools(kit);
  registerPullRequestAuthoringTools(kit);
  registerTagTools(kit);
  registerFileTools(kit);
  registerCommitTools(kit);
}
