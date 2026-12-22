import type { ConsentServer } from "../../../shared/consent-kit.ts";
import { registerManifestTools } from "./tools/manifests.ts";
import { registerReadTools } from "./tools/reading.ts";
import { createKubernetesRegistrars } from "./tools/registrars.ts";
import { registerWorkloadTools } from "./tools/workloads.ts";

export { planHash, SECRET_DIFF_WITHHELD } from "./tools/manifest-plan.ts";

/** Tool names exposed by this connector — for contract/introspection tests. */
export const KUBERNETES_TOOL_NAMES = [
  "k8s_pod_list",
  "k8s_deployment_get",
  "k8s_deployment_list",
  "k8s_event_list",
  "k8s_rollout_restart",
  "k8s_pod_delete",
  "k8s_deployment_scale",
  "k8s_manifest_plan",
  "k8s_manifest_apply",
] as const;

export function registerKubernetesTools(
  server: ConsentServer & { tool: (...args: never) => unknown },
): void {
  const kit = createKubernetesRegistrars(server);
  registerReadTools(kit);
  registerWorkloadTools(kit);
  registerManifestTools(kit);
}
