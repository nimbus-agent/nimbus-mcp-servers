/** Read tools: pods, deployments and events. */

import { z } from "zod";
import { cliArg } from "../../../../shared/cli-json-kit.ts";
import { isKubectlNotFound, projectDeployment } from "../../../../shared/k8s-deployment-view.ts";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import { kubectlJson } from "./kubectl.ts";
import type { KubernetesRegistrars } from "./registrars.ts";

/** Reads: `context` is optional; when given it must be the effective one. */
const readSchema = z.object({ context: cliArg.optional(), namespace: cliArg.optional() });

async function k8sListNamespacedResource(
  p: { context?: string | undefined; namespace?: string | undefined },
  resource: string,
) {
  const data = await kubectlJson(["get", resource, "-n", p.namespace ?? "default"], p.context);
  return jsonResult(data ?? {});
}

export function registerReadTools(kit: KubernetesRegistrars): void {
  const { reg } = kit;

  reg(
    "k8s_pod_list",
    "List pods in a namespace (default namespace: default). `context` is optional; when given it must be the configured context (`KUBE_CONTEXT`, else the kubeconfig's current one).",
    readSchema,
    (p) => k8sListNamespacedResource(p, "pods"),
  );

  reg(
    "k8s_deployment_get",
    "Get one deployment's state: {name, namespace, replicas, readyReplicas, generation, observedGeneration, restartedAt, images}. The before-state of a restart or a scale. `context` is optional; when given it must be the configured context.",
    z.object({ context: cliArg.optional(), namespace: cliArg.optional(), name: cliArg }),
    async (p) => {
      let data: unknown;
      try {
        data = await kubectlJson(
          ["get", "deployment", p.name, "-n", p.namespace ?? "default"],
          p.context,
        );
      } catch (e) {
        // Exit code of a missing object is not documented, so NotFound is read from the message.
        if (e instanceof Error && isKubectlNotFound(e.message)) {
          throw new Error("deployment not found", { cause: e });
        }
        throw e;
      }
      return jsonResult(projectDeployment(data));
    },
  );

  reg(
    "k8s_deployment_list",
    "List deployments in a namespace. `context` is optional; when given it must be the configured context.",
    readSchema,
    (p) => k8sListNamespacedResource(p, "deployments"),
  );

  reg(
    "k8s_event_list",
    "List events in a namespace. `context` is optional; when given it must be the configured context.",
    readSchema,
    (p) => k8sListNamespacedResource(p, "events"),
  );
}
