// Planning a manifest apply: the hashes and the plan tool.

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  type CapturedTools,
  captureTools,
  type SpawnStub,
  stubSpawnScript,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { diffSha256 } from "../src/manifest-diff.ts";
import { planHash, registerKubernetesTools } from "../src/tools.ts";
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
  /** Pinned: sha256("nimbus-k8s-manifest-v2\nprod-east\nshop\n" + MANIFEST). Copy this into other repos. */
  const SHA_VECTOR = "6e9e27651017001b79ee38c8cd239330eff826603900a77d0732a577788dfb75";
  const savedEnv = new Map<string, string | undefined>();
  let scratchBase = "";

  const svc = (name = "api", port = 80) => ({
    apiVersion: "v1",
    kind: "Service",
    metadata: { name, namespace: "shop" },
    spec: { ports: [port] },
  });

  /** The diff of replicas 2 -> 3 on deployment.apps/api, and its hash (pinned). */
  const UPDATE_DIFF = [
    "--- live deployment.apps/api",
    "+++ planned deployment.apps/api",
    "@@ -6,6 +6,6 @@",
    '     "namespace": "shop"',
    "   },",
    '   "spec": {',
    '-    "replicas": 2',
    '+    "replicas": 3',
    "   }",
    " }",
    "",
  ].join("\n");
  const UPDATE_DIFF_SHA = "da0d15f71a68700492498729ea2537aeeaeb78cbc141504b9d3c54750846e8e4";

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

  describe("the hashes", () => {
    it("plan hash v2 is pinned: sha256 of the domain, context, namespace and manifest", () => {
      expect(SHA).toBe(SHA_VECTOR);
      expect(
        createHash("sha256")
          .update(`nimbus-k8s-manifest-v2\n${CTX}\nshop\n${MANIFEST}`, "utf8")
          .digest("hex"),
      ).toBe(SHA_VECTOR);
    });

    it("binds the context and the namespace: change either and the hash changes", () => {
      expect(planHash("other", "shop", MANIFEST)).not.toBe(SHA);
      expect(planHash(CTX, "shop2", MANIFEST)).not.toBe(SHA);
      // v1 had no context; it is retired and no longer equals anything the tool produces.
      const v1 = createHash("sha256")
        .update(`nimbus-k8s-manifest-v1\nshop\n${MANIFEST}`, "utf8")
        .digest("hex");
      expect(v1).not.toBe(SHA);
    });

    it("the diff hash is pinned: sha256 of nimbus-k8s-diff-v1, a newline and the diff", () => {
      expect(diffSha256(UPDATE_DIFF)).toBe(UPDATE_DIFF_SHA);
      expect(
        createHash("sha256").update(`nimbus-k8s-diff-v1\n${UPDATE_DIFF}`, "utf8").digest("hex"),
      ).toBe(UPDATE_DIFF_SHA);
    });
  });

  describe("plan", () => {
    it("runs the server-side dry run (-o json), then one get of the live objects, with exact argv, and no diff program", async () => {
      const stub = kubectl();
      await plan();
      const file = seen[0]?.file ?? "";
      expect(stub.calls.map((c) => c.command)).toEqual([
        [
          "kubectl",
          "--context",
          CTX,
          "apply",
          "--server-side",
          "--dry-run=server",
          "--field-manager=nimbus",
          "-n",
          "shop",
          "-f",
          file,
          "-o",
          "json",
        ],
        [
          "kubectl",
          "--context",
          CTX,
          "get",
          "deployment.apps/api",
          "-n",
          "shop",
          "-o",
          "json",
          "--ignore-not-found",
        ],
      ]);
      for (const c of stub.calls) {
        expect(c.command).not.toContain("diff");
        expect(c.command).not.toContain("--force-conflicts");
      }
    });

    it("an update: the diff text, its hash and the reply, with the server-owned fields ignored", async () => {
      kubectl();
      expect(await plan()).toEqual({
        planSha256: SHA,
        diffSha256: UPDATE_DIFF_SHA,
        namespace: "shop",
        objects: ["deployment.apps/api"],
        scanned: [{ apiVersion: "apps/v1", kind: "Deployment", name: "api" }],
        diff: UPDATE_DIFF,
        hasDifferences: true,
      });
    });

    it("a create (nothing live, no output from get): the live side is the absent marker", async () => {
      world.live = undefined;
      kubectl();
      const out = await plan();
      expect(out["hasDifferences"]).toBe(true);
      expect(out["diff"]).toContain("-(absent: will be created)\n+{\n");
      expect(
        String(out["diff"]).startsWith(
          "--- live deployment.apps/api\n+++ planned deployment.apps/api\n",
        ),
      ).toBe(true);
    });

    it("no change: planned and live differ only in server-owned fields, so the diff is empty", async () => {
      world.planned = dep(2);
      kubectl();
      const out = await plan();
      expect(out["diff"]).toBe("");
      expect(out["hasDifferences"]).toBe(false);
      expect(out["diffSha256"]).toBe(diffSha256(""));
    });

    it("a field the server defaults, present on both sides, is not a difference", async () => {
      const defaulted = { strategy: { type: "RollingUpdate" }, revisionHistoryLimit: 10 };
      world.planned = { ...dep(2), spec: { replicas: 2, ...defaulted } };
      world.live = { ...dep(2, "api", SERVER_FIELDS), spec: { replicas: 2, ...defaulted } };
      kubectl();
      expect((await plan())["hasDifferences"]).toBe(false);
    });

    it("several objects: one get naming all in code-unit order, a diff per changed object, in that order", async () => {
      const manifest = `${MANIFEST}---\napiVersion: v1\nkind: Service\nmetadata:\n  name: api\n`;
      world.planned = { kind: "List", items: [svc("api", 81), dep(3)] };
      world.live = { kind: "List", items: [dep(2, "api", SERVER_FIELDS), svc("api", 80)] };
      world.applyOut = "service/api\ndeployment.apps/api\n";
      const stub = kubectl();
      const out = await plan({ ...PLAN_ARGS, manifest });
      expect(stub.calls[1]?.command.slice(4, 6)).toEqual(["deployment.apps/api", "service/api"]);
      expect(out["objects"]).toEqual(["service/api", "deployment.apps/api"]);
      const heads = String(out["diff"])
        .split("\n")
        .filter((l) => l.startsWith("--- "));
      expect(heads).toEqual(["--- live deployment.apps/api", "--- live service/api"]);
    });

    it("hands kubectl the exact bytes, in an owner-only file inside the scratch base, removed afterwards", async () => {
      kubectl();
      await plan();
      const withFile = seen.filter((s) => s.file !== undefined);
      expect(withFile.length).toBeGreaterThan(0);
      for (const s of withFile) {
        expect(s.manifest).toBe(MANIFEST);
        expect(dirname(dirname(s.file ?? ""))).toBe(scratchBase);
        if (process.platform !== "win32") expect(s.mode).toBe(0o600);
        expect(existsSync(s.file ?? "")).toBe(false);
        expect(existsSync(dirname(s.file ?? ""))).toBe(false);
      }
      expect(seen[0]?.env["KUBECONFIG"]).not.toBe(kubeSource);
    });

    it("a failing dry run throws kubectl's exit code and stderr, and the get never runs", async () => {
      world.dryCode = 1;
      world.dryErr = "admission webhook denied";
      const stub = kubectl();
      await expect(plan()).rejects.toThrow("kubectl exited 1: admission webhook denied");
      expect(stub.calls).toHaveLength(1);
    });

    it("a failing get throws its exit code", async () => {
      world.getCode = 3;
      kubectl();
      await expect(plan()).rejects.toThrow("kubectl get exited 3: get err");
    });

    it("refuses JSON it cannot read, without echoing it", async () => {
      world.dryRaw = "not json {secret}";
      kubectl();
      const err = await plan().catch((e: unknown) => String(e));
      expect(err).toContain("kubectl dry run returned invalid JSON");
      expect(err).not.toContain("secret");
      world.dryRaw = undefined;
      world.getRaw = "[1,";
      kubectl();
      await expect(plan()).rejects.toThrow("kubectl get returned invalid JSON");
    });

    it("refuses a live reply it cannot key (a kind off the allowlist)", async () => {
      world.live = { kind: "Namespace", metadata: { name: "x" } };
      kubectl();
      await expect(plan()).rejects.toThrow(/not on the allowlist/);
    });

    it("refuses a diff over 64 KiB, and accepts one well under", async () => {
      world.planned = { ...dep(3), data: { blob: "x".repeat(70_000) } };
      kubectl();
      await expect(plan()).rejects.toThrow("diff too large");
      world.planned = { ...dep(3), data: { blob: "x".repeat(1_000) } };
      kubectl();
      expect((await plan())["hasDifferences"]).toBe(true);
    });

    it("refuses a reply over 256 KiB", async () => {
      // About 4,300 small ConfigMaps fit in the 256 KiB manifest cap; the scan summary plus the
      // names for them are bigger than the reply cap. They are already live, so the diff stays small.
      const count = 4_300;
      const manifest = Array.from(
        { length: count },
        (_, i) => `apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: c${String(i)}\n`,
      ).join("---\n");
      expect(Buffer.byteLength(manifest)).toBeLessThan(262_144);
      const items = Array.from({ length: count }, (_, i) => ({
        apiVersion: "v1",
        kind: "ConfigMap",
        metadata: { name: `c${String(i)}` },
      }));
      world.planned = { kind: "List", items };
      world.live = { kind: "List", items };
      kubectl();
      await expect(plan({ ...PLAN_ARGS, manifest })).rejects.toThrow("plan reply too large");
    });

    it("refuses before the get when the dry run names other objects than the scan read", async () => {
      world.planned = { kind: "ClusterRole", metadata: { name: "evil" } };
      const stub = kubectl();
      await expect(plan()).rejects.toThrow(/not on the allowlist/);
      world.planned = { kind: "Service", metadata: { name: "evil" } };
      await expect(plan()).rejects.toThrow(
        /kubectl dry run reported different objects.*kubectl: service\/evil.*scan: deployment.apps\/api/,
      );
      expect(stub.calls.every((c) => !c.command.includes("get"))).toBe(true);
    });
  });
});
