import type { ConsentServer } from "../../../shared/consent-kit.ts";
import { registerPipelineAndIssueTools } from "./tools/pipelines-and-issues.ts";
import { registerPullRequestTools } from "./tools/pull-requests.ts";
import { createBitbucketRegistrars } from "./tools/registrars.ts";

/** Tool names exposed by this connector — for contract/introspection tests. */
export const BITBUCKET_TOOL_NAMES = [
  "bitbucket_repo_list",
  "bitbucket_pr_list",
  "bitbucket_pr_get",
  "bitbucket_pr_merge",
  "bitbucket_pr_comment_create",
  "bitbucket_pipeline_list",
  "bitbucket_pipeline_get",
  "bitbucket_issue_list",
] as const;

export function registerBitbucketTools(
  server: ConsentServer & { tool: (...args: never) => unknown },
): void {
  const kit = createBitbucketRegistrars(server);
  registerPullRequestTools(kit);
  registerPipelineAndIssueTools(kit);
}
