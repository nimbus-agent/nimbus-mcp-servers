import type { ConsentServer } from "../../../shared/consent-kit.ts";
import { createGithubActionsRegistrars } from "./tools/registrars.ts";
import { registerRunActionTools } from "./tools/run-actions.ts";
import { registerRunReadTools } from "./tools/runs.ts";

/** Tool names exposed by this connector — for contract/introspection tests. */
export const GITHUB_ACTIONS_TOOL_NAMES = [
  "gha_workflow_list",
  "gha_run_list",
  "gha_run_get",
  "gha_run_jobs",
  "gha_run_log",
  "gha_run_trigger",
  "gha_run_cancel",
] as const;

export function registerGithubActionsTools(
  server: ConsentServer & { tool: (...args: never) => unknown },
): void {
  const kit = createGithubActionsRegistrars(server);
  registerRunReadTools(kit);
  registerRunActionTools(kit);
}
