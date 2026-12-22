import type { ConsentServer } from "../../../shared/consent-kit.ts";
import { registerReadTools } from "./tools/reading.ts";
import { createCircleciRegistrars } from "./tools/registrars.ts";
import { registerWriteTools } from "./tools/writing.ts";

export { projectJob } from "./tools/api.ts";

/** Tool names exposed by this connector — for contract/introspection tests. */
export const CIRCLECI_TOOL_NAMES = [
  "circleci_pipeline_list",
  "circleci_pipeline_get",
  "circleci_workflow_list",
  "circleci_job_list",
  "circleci_job_artifacts",
  "circleci_job_get",
  "circleci_pipeline_trigger",
  "circleci_job_cancel",
] as const;

export function registerCircleciTools(
  server: ConsentServer & { tool: (...args: never) => unknown },
): void {
  const kit = createCircleciRegistrars(server);
  registerReadTools(kit);
  registerWriteTools(kit);
}
