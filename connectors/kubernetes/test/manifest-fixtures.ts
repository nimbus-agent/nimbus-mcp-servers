// Fixtures shared by the Kubernetes tool tests.

import { readFileSync, statSync } from "node:fs";
import type { ScriptedReply } from "../../../scripts/connector-tool-harness.ts";

export const CTX = "prod-east";
export const KUBECONFIG_BODY = "apiVersion: v1\nkind: Config\n";

export const dep = (replicas: number, name = "api", server: Record<string, unknown> = {}) => ({
  apiVersion: "apps/v1",
  kind: "Deployment",
  metadata: { name, namespace: "shop", ...server },
  spec: { replicas },
});

/** What a live object carries on top of the planned one: fields the server owns. */
export const SERVER_FIELDS = {
  uid: "11111111",
  resourceVersion: "42",
  generation: 7,
  creationTimestamp: "2026-01-01T00:00:00Z",
  managedFields: [{ manager: "kubectl" }],
  annotations: { "kubectl.kubernetes.io/last-applied-configuration": "{}" },
};

/** What the fake kubectl saw of each call, read at spawn time (the tool removes the files after). */
export interface Seen {
  command: readonly string[];
  env: Record<string, string | undefined>;
  manifest: string | undefined;
  mode: number | undefined;
  file: string | undefined;
}

export const json = (v: unknown) => (v === undefined ? "" : JSON.stringify(v));

/**
 * A fake cluster: the state a fake kubectl answers for, and what it saw of each call. A test changes
 * `world` between calls to move the cluster.
 */
export function fakeCluster() {
  const seen: Seen[] = [];
  const world = {
    planned: dep(3) as unknown,
    live: dep(2, "api", SERVER_FIELDS) as unknown,
    dryCode: 0,
    dryErr: "",
    dryRaw: undefined as string | undefined,
    getCode: 0,
    getRaw: undefined as string | undefined,
    applyCode: 0,
    applyOut: "deployment.apps/api\n",
    applyErr: "",
    current: "prod-east",
  };
  /** Puts back what a test may have changed, except the current context. */
  const reset = (): void => {
    world.planned = dep(3);
    world.live = dep(2, "api", SERVER_FIELDS);
    world.dryCode = 0;
    world.dryErr = "";
    world.dryRaw = undefined;
    world.getCode = 0;
    world.getRaw = undefined;
    world.applyCode = 0;
    world.applyOut = "deployment.apps/api\n";
    world.applyErr = "";
  };
  const answer = (
    command: readonly string[],
    env: Record<string, string | undefined>,
  ): ScriptedReply => {
    const at = command.indexOf("-f");
    const file = at === -1 ? undefined : command[at + 1];
    seen.push({
      command: [...command],
      env,
      file,
      manifest: file === undefined ? undefined : readFileSync(file, "utf8"),
      mode: file === undefined ? undefined : statSync(file).mode & 0o777,
    });
    if (command.includes("current-context")) return { stdout: `${world.current}\n` };
    if (command.includes("apply") && command.includes("--dry-run=server")) {
      return {
        exitCode: world.dryCode,
        stdout: world.dryRaw ?? json(world.planned),
        stderr: world.dryErr,
      };
    }
    if (command.includes("apply")) {
      return { exitCode: world.applyCode, stdout: world.applyOut, stderr: world.applyErr };
    }
    return {
      exitCode: world.getCode,
      stdout: world.getRaw ?? json(world.live),
      stderr: "get err",
    };
  };
  return { world, seen, reset, answer };
}

export const svc = (name = "api", port = 80) => ({
  apiVersion: "v1",
  kind: "Service",
  metadata: { name, namespace: "shop" },
  spec: { ports: [port] },
});
