import type { ConsentServer } from "../../../shared/consent-kit.ts";
import { registerBuildTools } from "./tools/builds.ts";
import { registerJobTools } from "./tools/jobs.ts";
import { createJenkinsRegistrars } from "./tools/registrars.ts";

export { jenkinsGetJsonExpectOk } from "./tools/rest.ts";

/** Tool names exposed by this connector — for contract/introspection tests. */
export const JENKINS_TOOL_NAMES = [
  "jenkins_job_list",
  "jenkins_job_get",
  "jenkins_build_list",
  "jenkins_build_get",
  "jenkins_build_trigger",
  "jenkins_build_abort",
  "jenkins_build_log_tail",
] as const;

export function registerJenkinsTools(
  server: ConsentServer & { tool: (...args: never) => unknown },
): void {
  const kit = createJenkinsRegistrars(server);
  registerJobTools(kit);
  registerBuildTools(kit);
}
