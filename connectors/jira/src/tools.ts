import type { ConsentServer } from "../../../shared/consent-kit.ts";
import { registerIssueWriteTools } from "./tools/issue-writes.ts";
import { registerIssueTools } from "./tools/issues.ts";
import { registerOpsAlertTools } from "./tools/ops-alerts.ts";
import { registerPlanningTools } from "./tools/planning.ts";
import { createJiraRegistrars } from "./tools/registrars.ts";
import { registerWorkflowTools } from "./tools/workflow.ts";

export { resetJiraCloudIdCacheForTests } from "./tools/ops-api.ts";

/** Tool names exposed by this connector — for contract/introspection tests. */
export const JIRA_TOOL_NAMES = [
  "jira_issue_list",
  "jira_issue_get",
  "jira_issue_create",
  "jira_issue_update",
  "jira_comment_add",
  "jira_issue_transitions_list",
  "jira_issue_transition",
  "jira_issue_assign",
  "jira_board_list",
  "jira_sprint_list",
  "jira_epic_list",
  "jira_ops_alert_get",
  "jira_ops_alert_list",
  "jira_ops_alert_request_status",
  "jira_ops_alert_acknowledge",
  "jira_ops_alert_close",
] as const;

export function registerJiraTools(
  server: ConsentServer & { tool: (...args: never) => unknown },
): void {
  const kit = createJiraRegistrars(server);
  registerIssueTools(kit);
  registerIssueWriteTools(kit);
  registerWorkflowTools(kit);
  registerPlanningTools(kit);
  registerOpsAlertTools(kit);
}
