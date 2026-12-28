/** Manifest tools: the plan an approval is shown, and the apply bound to it. */

import { readFile } from "node:fs/promises";
import { z } from "zod";
import { cliArg } from "../../../../shared/cli-json-kit.ts";
import { refusalOf } from "../../../../shared/error-text.ts";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import { withScratchDir } from "../../../../shared/private-scratch.ts";
import { runCliCode } from "../../../../shared/run-cli-json.ts";
import { CONTEXT_MISMATCH, kubectlBase, withKube } from "./kubectl.ts";
import {
  assertApprovedHash,
  assertSameObjects,
  CLUSTER_CHANGED,
  type Computed,
  checkedManifest,
  computePlan,
  kubectlFailure,
  MANIFEST_MAX_BYTES,
  objectLines,
  PLAN_REPLY_MAX_BYTES,
  planHash,
  sameHex,
  writeManifestFile,
} from "./manifest-plan.ts";
import type { KubernetesRegistrars } from "./registrars.ts";

export function registerManifestTools(kit: KubernetesRegistrars): void {
  const { registerPrepareTool, registerWriteTool } = kit;

  registerPrepareTool(
    "k8s_manifest_plan",
    { scopeTargetOf: (p) => ({ kind: "namespace", value: p.namespace }) },
    "Plan a k8s_manifest_apply: scan the manifest (namespaced kinds from an allowlist only, in the given namespace), ask the API server for a server-side dry run, read the same objects as they are now, and diff the two in this connector (no `diff` program). Returns {planSha256, diffSha256, namespace, objects, scanned, diff, hasDifferences}; the apply must be given the same context, namespace, manifest, planSha256 and diffSha256. `context` must be the configured context (`KUBE_CONTEXT`, else the kubeconfig's current one) and is part of planSha256. Changes nothing.",
    z.object({
      context: cliArg,
      namespace: cliArg,
      manifest: z.string().min(1).max(MANIFEST_MAX_BYTES),
    }),
    async (p) => {
      const { bytes, scanned } = checkedManifest(p);
      const reply = await withScratchDir("nimbus-k8s-", async (dir) => {
        const file = await writeManifestFile(dir, bytes);
        return withKube(p.context, async (kube, context) => {
          const plan = await computePlan(kube, context, p.namespace, file, scanned);
          return {
            planSha256: planHash(context, p.namespace, p.manifest),
            diffSha256: plan.diffSha256,
            namespace: p.namespace,
            objects: plan.objects,
            scanned,
            diff: plan.diff,
            hasDifferences: plan.hasDifferences,
          };
        });
      });
      if (Buffer.byteLength(JSON.stringify(reply), "utf8") > PLAN_REPLY_MAX_BYTES) {
        throw new Error("plan reply too large");
      }
      return jsonResult(reply);
    },
  );

  registerWriteTool(
    "k8s_manifest_apply",
    {
      mutates: "kubernetes.manifest.apply",
      // An applied manifest is not undone by this tool; the objects it names are all that remain.
      recoverable: false,
      capturePreState: (p) =>
        Promise.resolve({
          context: p.context,
          namespace: p.namespace,
          planSha256: p.planSha256,
          diffSha256: p.diffSha256,
          objects: checkedManifest(p).scanned,
        }),
      scopeTargetOf: (p) => ({ kind: "namespace", value: p.namespace }),
      // Standalone only: a manifest no consent could make safe is refused before any prompt. The
      // handler repeats the same checks, because gateway mode registers the raw handler. The hash
      // needs the effective context, which may take a kubectl call, so it is checked here only when
      // KUBE_CONTEXT names it; the handler always checks it.
      refuseBefore: (p) =>
        refusalOf(() => {
          checkedManifest(p);
          const configured = process.env["KUBE_CONTEXT"]?.trim();
          if (configured === undefined || configured === "") return;
          if (p.context !== configured) throw new Error(CONTEXT_MISMATCH);
          assertApprovedHash(configured, p);
        }),
    },
    "Apply a manifest with a server-side apply, in the given context and namespace. The context, namespace and manifest must be the ones k8s_manifest_plan planned (planSha256), and diffSha256 must be the plan's: the apply first recomputes the plan against the cluster and applies only if the diff is the one that was approved, else it throws 'the cluster changed since the plan was approved' and applies nothing. The manifest must hold namespaced objects of allowlisted kinds only. `context` must be the configured context.",
    z.object({
      context: cliArg,
      namespace: cliArg,
      manifest: z.string().min(1).max(MANIFEST_MAX_BYTES),
      planSha256: z.string().regex(/^[0-9a-f]{64}$/),
      diffSha256: z.string().regex(/^[0-9a-f]{64}$/),
    }),
    async (p) => {
      const { bytes, scanned } = checkedManifest(p);
      return withScratchDir("nimbus-k8s-", async (dir) => {
        const file = await writeManifestFile(dir, bytes);
        return withKube(p.context, async (kube, context) => {
          assertApprovedHash(context, p);
          // The re-diff: exactly the plan's dry run, get and diff, again, now. Any failure of it, or
          // a diff that is not the approved one, means the cluster is not what the owner saw.
          let again: Computed;
          try {
            again = await computePlan(kube, context, p.namespace, file, scanned);
          } catch (e) {
            throw new Error(CLUSTER_CHANGED, { cause: e });
          }
          if (!sameHex(again.diffSha256, p.diffSha256)) throw new Error(CLUSTER_CHANGED);
          // The file the real apply reads must still hold the approved bytes: the re-diff ran
          // child processes on the same file, and on Windows the 0600 mode is not enforced.
          if (!bytes.equals(await readFile(file))) {
            throw new Error("the manifest file changed before the apply");
          }
          const applied = await runCliCode(
            [
              ...kubectlBase(context),
              "apply",
              "--server-side",
              "--field-manager=nimbus",
              "-n",
              p.namespace,
              "-f",
              file,
              "-o",
              "name",
            ],
            kube,
          );
          if (applied.code !== 0) {
            throw kubectlFailure("kubectl", applied.code, applied.stderr, scanned);
          }
          const objects = objectLines(applied.stdout);
          // After the fact: the objects are already applied, so this is reported, not prevented.
          assertSameObjects(objects, scanned, "applied and");
          return jsonResult({ ok: true, status: "applied", objects });
        });
      });
    },
  );
}
