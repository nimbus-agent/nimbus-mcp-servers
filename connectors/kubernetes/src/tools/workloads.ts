/** Writes on running workloads: restart a rollout, delete a pod, scale a deployment. */

import { z } from "zod";
import { cliArg } from "../../../../shared/cli-json-kit.ts";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import { runCliOkThrowing } from "../../../../shared/run-cli-json.ts";
import { kubectlBase, withKube } from "./kubectl.ts";
import type { KubernetesRegistrars } from "./registrars.ts";

export function registerWorkloadTools(kit: KubernetesRegistrars): void {
  const { registerWriteTool } = kit;

  registerWriteTool(
    "k8s_rollout_restart",
    {
      mutates: "kubernetes.rollout.restart",
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "namespace", value: p.namespace }),
    },
    "Restart a rollout (e.g. deployment). `context` and `namespace` are required; `context` must be the configured context (`KUBE_CONTEXT`, else the kubeconfig's current one).",
    z.object({
      context: cliArg,
      namespace: cliArg,
      resourceType: cliArg,
      name: cliArg,
    }),
    async (p) => {
      await withKube(p.context, (env, context) =>
        runCliOkThrowing(
          [
            ...kubectlBase(context),
            "rollout",
            "restart",
            p.resourceType,
            p.name,
            "-n",
            p.namespace,
          ],
          env,
        ),
      );
      return jsonResult({ ok: true });
    },
  );

  registerWriteTool(
    "k8s_pod_delete",
    {
      mutates: "kubernetes.pod.delete",
      // A deleted pod is not restorable; its identity is all that remains to record.
      recoverable: false,
      capturePreState: (p) =>
        Promise.resolve({ context: p.context, namespace: p.namespace, podName: p.podName }),
      scopeTargetOf: (p) => ({ kind: "namespace", value: p.namespace }),
    },
    "Delete a pod. `context` and `namespace` are required; `context` must be the configured context.",
    z.object({
      context: cliArg,
      namespace: cliArg,
      podName: cliArg,
    }),
    async (p) => {
      await withKube(p.context, (env, context) =>
        runCliOkThrowing(
          [...kubectlBase(context), "delete", "pod", p.podName, "-n", p.namespace],
          env,
        ),
      );
      return jsonResult({ ok: true });
    },
  );

  registerWriteTool(
    "k8s_deployment_scale",
    {
      mutates: "kubernetes.deployment.scale",
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "namespace", value: p.namespace }),
    },
    "Scale a deployment. `context` and `namespace` are required; `context` must be the configured context.",
    z.object({
      context: cliArg,
      namespace: cliArg,
      deploymentName: cliArg,
      replicas: z.number().int().min(0),
    }),
    async (p) => {
      await withKube(p.context, (env, context) =>
        runCliOkThrowing(
          [
            ...kubectlBase(context),
            "scale",
            "deployment",
            p.deploymentName,
            "-n",
            p.namespace,
            `--replicas=${String(p.replicas)}`,
          ],
          env,
        ),
      );
      return jsonResult({ ok: true });
    },
  );
}
