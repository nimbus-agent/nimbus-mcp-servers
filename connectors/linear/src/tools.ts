import type { ConsentServer } from "../../../shared/consent-kit.ts";
import { registerIssueLabelTools } from "./tools/issue-labels.ts";
import { registerIssueWriteTools } from "./tools/issue-writes.ts";
import { registerIssueTools } from "./tools/issues.ts";
import { registerDirectoryTools, registerPlanningTools } from "./tools/planning.ts";
import { createLinearRegistrars } from "./tools/registrars.ts";

/** Tool names exposed by this connector — for contract/introspection tests. */
export const LINEAR_TOOL_NAMES = [
  "linear_issue_list",
  "linear_issue_get",
  "linear_issue_create",
  "linear_issue_update",
  "linear_comment_create",
  "linear_issue_labels_add",
  "linear_issue_labels_remove",
  "linear_project_list",
  "linear_project_get",
  "linear_cycle_list",
  "linear_roadmap_list",
  "linear_member_list",
] as const;

export function registerLinearTools(
  server: ConsentServer & { tool: (...args: never) => unknown },
): void {
  const kit = createLinearRegistrars(server);
  registerIssueTools(kit);
  registerIssueWriteTools(kit);
  registerIssueLabelTools(kit);
  registerPlanningTools(kit);
  registerDirectoryTools(kit);
}
