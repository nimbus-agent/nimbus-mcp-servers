// What a manifest plan withholds, binds and refuses.

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type CapturedTools,
  captureTools,
  refusalSaying,
  type SpawnStub,
  stubSpawnScript,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { diffSha256 } from "../src/manifest-diff.ts";
import { planHash, registerKubernetesTools, SECRET_DIFF_WITHHELD } from "../src/tools.ts";
import { CTX, dep, fakeCluster, KUBECONFIG_BODY, SERVER_FIELDS } from "./manifest-fixtures.ts";

let tools: CapturedTools;
let spawn: SpawnStub | undefined;
const saved = new Map<string, string | undefined>();
let kubeDir = "";
let kubeSource = "";

beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
  for (const key of ["KUBECONFIG", "KUBE_CONTEXT"]) saved.set(key, process.env[key]);
  kubeDir = mkdtempSync(join(tmpdir(), "k8s-test-"));
  kubeSource = join(kubeDir, "kubeconfig");
  writeFileSync(kubeSource, KUBECONFIG_BODY);
  process.env["KUBECONFIG"] = kubeSource;
  process.env["KUBE_CONTEXT"] = CTX;
  tools = captureTools(registerKubernetesTools);
});

afterEach(() => {
  spawn?.restore();
  spawn = undefined;
  for (const [key, value] of saved) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  rmSync(kubeDir, { recursive: true, force: true });
  resetConnectorModeForTests();
});

describe("k8s_manifest_plan and k8s_manifest_apply", () => {
  const MANIFEST = "apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: api\n";
  const SHA = planHash(CTX, "shop", MANIFEST);
  const savedEnv = new Map<string, string | undefined>();
  let scratchBase = "";

  const svc = (name = "api", port = 80) => ({
    apiVersion: "v1",
    kind: "Service",
    metadata: { name, namespace: "shop" },
    spec: { ports: [port] },
  });

  const cluster = fakeCluster();
  const { world, seen } = cluster;

  /** A fake kubectl over {@link world}. */
  function kubectl(): SpawnStub {
    seen.length = 0;
    spawn?.restore();
    spawn = stubSpawnScript(cluster.answer);
    return spawn;
  }

  beforeEach(() => {
    cluster.reset();
    for (const key of ["NIMBUS_CONNECTOR_SCRATCH_DIR", "KUBECTL_EXTERNAL_DIFF"]) {
      savedEnv.set(key, process.env[key]);
    }
    scratchBase = mkdtempSync(join(tmpdir(), "k8s-scratch-"));
    process.env["NIMBUS_CONNECTOR_SCRATCH_DIR"] = scratchBase;
  });

  afterEach(() => {
    for (const [key, value] of savedEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(scratchBase, { recursive: true, force: true });
  });

  const PLAN_ARGS = { context: CTX, namespace: "shop", manifest: MANIFEST };

  const plan = (args: Record<string, unknown> = PLAN_ARGS) =>
    tools.callJson("k8s_manifest_plan", args) as Promise<Record<string, unknown>>;

  describe("plan", () => {
    it("compares the dry run's names to the scan as a multiset, whatever their order", async () => {
      const manifest = `${MANIFEST}---\napiVersion: v1\nkind: Service\nmetadata:\n  name: api\n`;
      world.planned = { kind: "List", items: [svc(), dep(3)] };
      kubectl();
      expect((await plan({ ...PLAN_ARGS, manifest }))["objects"]).toEqual([
        "service/api",
        "deployment.apps/api",
      ]);
      world.planned = { kind: "List", items: [svc()] };
      await expect(plan({ ...PLAN_ARGS, manifest })).rejects.toThrow(/different objects/);
      world.planned = { kind: "List", items: [svc(), svc()] };
      await expect(plan({ ...PLAN_ARGS, manifest })).rejects.toThrow(/twice/);
    });

    const SECRET =
      "apiVersion: v1\nkind: Secret\nmetadata:\n  name: s\nstringData:\n  pw: topsecret\n";
    const secretObj = (pw: string) => ({
      apiVersion: "v1",
      kind: "Secret",
      metadata: { name: "s", namespace: "shop" },
      data: { pw },
    });

    it("withholds kubectl's stderr when the manifest holds a Secret", async () => {
      world.dryCode = 1;
      world.dryErr = 'invalid value "topsecret"';
      kubectl();
      const err = await plan({ ...PLAN_ARGS, manifest: SECRET }).catch((e: unknown) => String(e));
      expect(err).toContain("(stderr withheld: the manifest holds a Secret)");
      expect(err).not.toContain("topsecret");
    });

    it("withholds the diff body, but not the fact of a difference, when the manifest holds a Secret", async () => {
      world.planned = secretObj("dG9wc2VjcmV0");
      world.live = secretObj("b2xk");
      kubectl();
      const out = await plan({ ...PLAN_ARGS, manifest: SECRET });
      expect(out["diff"]).toBe(`${SECRET_DIFF_WITHHELD}\n`);
      expect(out["hasDifferences"]).toBe(true);
      expect(out["diffSha256"]).toBe(diffSha256(`${SECRET_DIFF_WITHHELD}\n`));
      expect(JSON.stringify(out)).not.toContain("dG9wc2VjcmV0");
    });

    it("with a Secret beside another object, shows and hashes that object's diff only", async () => {
      const both = `${SECRET}---\n${MANIFEST}`;
      world.planned = { kind: "List", items: [secretObj("dG9wc2VjcmV0"), dep(3)] };
      world.live = { kind: "List", items: [secretObj("b2xk"), dep(2, "api", SERVER_FIELDS)] };
      kubectl();
      const out = await plan({ ...PLAN_ARGS, manifest: both });
      const diff = String(out["diff"]);
      expect(diff.startsWith(`${SECRET_DIFF_WITHHELD}\n`)).toBe(true);
      expect(diff).toContain("planned deployment.apps/api");
      expect(diff).not.toContain("secret/s");
      expect(JSON.stringify(out)).not.toContain("dG9wc2VjcmV0");
      expect(JSON.stringify(out)).not.toContain("b2xk");
      expect(out["diffSha256"]).toBe(diffSha256(diff));
      // A live change to the Deployment alone changes the hash the apply re-plan compares.
      world.live = { kind: "List", items: [secretObj("b2xk"), dep(1, "api", SERVER_FIELDS)] };
      const again = await plan({ ...PLAN_ARGS, manifest: both });
      expect(again["diffSha256"]).not.toBe(out["diffSha256"]);
    });

    it("the plan hash binds the namespace and the context", async () => {
      kubectl();
      const a = await plan();
      const b = await plan({ ...PLAN_ARGS, namespace: "shop2" });
      expect(a["planSha256"]).toBe(SHA);
      expect(b["planSha256"]).toBe(planHash(CTX, "shop2", MANIFEST));
      expect(a).not.toHaveProperty("manifestSha256");
    });

    it("refuses a context that is not the configured one before any spawn, and requires both inputs", async () => {
      const stub = kubectl();
      await expect(plan({ ...PLAN_ARGS, context: "other" })).rejects.toThrow(
        "context does not match the configured context",
      );
      await expect(plan({ namespace: "shop", manifest: MANIFEST })).rejects.toThrow();
      await expect(plan({ context: CTX, manifest: MANIFEST })).rejects.toThrow();
      expect(stub.calls).toEqual([]);
    });

    it("with KUBE_CONTEXT unset, hashes the kubeconfig's current context", async () => {
      delete process.env["KUBE_CONTEXT"];
      world.current = "from-kubeconfig";
      const stub = kubectl();
      const out = await plan({ ...PLAN_ARGS, context: "from-kubeconfig" });
      expect(out["planSha256"]).toBe(planHash("from-kubeconfig", "shop", MANIFEST));
      expect(stub.calls[0]?.command).toEqual(["kubectl", "config", "current-context"]);
      expect(stub.calls[1]?.command.slice(0, 3)).toEqual([
        "kubectl",
        "--context",
        "from-kubeconfig",
      ]);
    });

    it("refuses a manifest over 256 KiB of UTF-8 bytes before any spawn", async () => {
      const stub = kubectl();
      // 140,000 two-byte characters: under the schema's character cap, over the byte cap.
      const manifest = `# ${"é".repeat(140_000)}\n${MANIFEST}`;
      await expect(plan({ ...PLAN_ARGS, manifest })).rejects.toThrow(
        "manifest is larger than 262144 bytes",
      );
      await expect(plan({ ...PLAN_ARGS, manifest: `#${"x".repeat(262_200)}` })).rejects.toThrow();
      expect(stub.calls).toEqual([]);
    });

    it("refuses a manifest the scanner refuses, before any spawn", async () => {
      const stub = kubectl();
      const cases = [
        "apiVersion: rbac.authorization.k8s.io/v1\nkind: ClusterRole\nmetadata:\n  name: x\n",
        MANIFEST.replace("name: api", "name: api\n  namespace: other"),
        `${MANIFEST}---\nkind: Namespace\napiVersion: v1\nmetadata:\n  name: x\n`,
        '{"apiVersion":"v1","kind":"Pod","metadata":{"name":"p"}}',
        'apiVersion: apps/v1\n"kind": ClusterRole\nmetadata:\n  name: x\n',
      ];
      for (const manifest of cases) {
        await expect(plan({ ...PLAN_ARGS, manifest })).rejects.toThrow(/manifest refused/);
      }
      expect(stub.calls).toEqual([]);
    });

    it("refuses a namespace kubectl would read as a flag, before any spawn", async () => {
      const stub = kubectl();
      await expect(plan({ ...PLAN_ARGS, namespace: "--kubeconfig=/x" })).rejects.toThrow(
        refusalSaying('must not start with "-"'),
      );
      expect(stub.calls).toEqual([]);
    });

    it.skipIf(process.platform !== "win32")(
      "on Windows under the gateway, refuses without a scratch directory, before any spawn",
      async () => {
        delete process.env["NIMBUS_CONNECTOR_SCRATCH_DIR"];
        const stub = kubectl();
        await expect(plan()).rejects.toThrow("NIMBUS_CONNECTOR_SCRATCH_DIR is not set");
        expect(stub.calls).toEqual([]);
      },
    );
  });
});
