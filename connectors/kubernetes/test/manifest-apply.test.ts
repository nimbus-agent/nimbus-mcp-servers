// Applying a planned manifest, in the gateway and standalone.

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  approvedStandaloneWrite,
  type CapturedTools,
  captureStandaloneTools,
  captureTools,
  type SpawnStub,
  stubSpawnScript,
  withEnv,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { planHash, registerKubernetesTools } from "../src/tools.ts";
import {
  CTX,
  dep,
  fakeCluster,
  json,
  KUBECONFIG_BODY,
  SERVER_FIELDS,
} from "./manifest-fixtures.ts";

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
  const APPLY_ARGS = { ...PLAN_ARGS, planSha256: SHA, diffSha256: UPDATE_DIFF_SHA };

  const plan = (args: Record<string, unknown> = PLAN_ARGS) =>
    tools.callJson("k8s_manifest_plan", args) as Promise<Record<string, unknown>>;

  describe("apply", () => {
    const CHANGED = "the cluster changed since the plan was approved";
    const apply = (args: Record<string, unknown> = APPLY_ARGS) =>
      tools.call("k8s_manifest_apply", args);
    const realApplies = (stub: SpawnStub) =>
      stub.calls.filter(
        (c) => c.command.includes("apply") && !c.command.includes("--dry-run=server"),
      );

    it("re-diffs (dry run, get), then runs one server-side apply and reports the objects", async () => {
      const stub = kubectl();
      expect(await tools.callJson("k8s_manifest_apply", APPLY_ARGS)).toEqual({
        ok: true,
        status: "applied",
        objects: ["deployment.apps/api"],
      });
      const file = seen[0]?.file ?? "";
      const base = ["kubectl", "--context", CTX];
      expect(stub.calls.map((c) => c.command)).toEqual([
        [
          ...base,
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
        [...base, "get", "deployment.apps/api", "-n", "shop", "-o", "json", "--ignore-not-found"],
        [
          ...base,
          "apply",
          "--server-side",
          "--field-manager=nimbus",
          "-n",
          "shop",
          "-f",
          file,
          "-o",
          "name",
        ],
      ]);
      for (const s of seen.filter((x) => x.file !== undefined)) expect(s.manifest).toBe(MANIFEST);
      expect(existsSync(file)).toBe(false);
      expect(stub.calls[0]?.env["KUBECONFIG"]).not.toBe(kubeSource);
      for (const c of stub.calls) expect(c.command).not.toContain("--force-conflicts");
    });

    it("applies what a real plan returned: plan, then apply with both of its hashes", async () => {
      kubectl();
      const planned = await plan();
      const stub = kubectl();
      expect(
        await tools.callJson("k8s_manifest_apply", {
          ...PLAN_ARGS,
          planSha256: planned["planSha256"],
          diffSha256: planned["diffSha256"],
        }),
      ).toMatchObject({ ok: true, status: "applied" });
      expect(realApplies(stub)).toHaveLength(1);
    });

    it("throws the fixed message and applies nothing when the cluster moved since the plan", async () => {
      kubectl();
      const planned = await plan();
      // Someone changed the live object after the owner approved the plan.
      world.live = dep(5, "api", SERVER_FIELDS);
      const stub = kubectl();
      await expect(
        apply({
          ...PLAN_ARGS,
          planSha256: planned["planSha256"],
          diffSha256: planned["diffSha256"],
        }),
      ).rejects.toThrow(new RegExp(`^${CHANGED}$`));
      expect(realApplies(stub)).toEqual([]);
    });

    it("throws the same fixed message when the diff hash is simply wrong", async () => {
      const stub = kubectl();
      await expect(apply({ ...APPLY_ARGS, diffSha256: "0".repeat(64) })).rejects.toThrow(
        new RegExp(`^${CHANGED}$`),
      );
      expect(realApplies(stub)).toEqual([]);
    });

    it("throws the same fixed message when the re-diff itself fails, whatever the failure", async () => {
      for (const set of [
        () => {
          world.dryCode = 1;
          world.dryErr = "webhook denied";
        },
        () => {
          world.getCode = 1;
        },
        () => {
          world.dryRaw = "garbage";
        },
        () => {
          world.planned = { kind: "Service", metadata: { name: "evil" } };
        },
      ]) {
        cluster.reset();
        set();
        const stub = kubectl();
        await expect(apply()).rejects.toThrow(new RegExp(`^${CHANGED}$`));
        expect(realApplies(stub)).toEqual([]);
      }
    });

    it("does not apply when the manifest file changed after the re-diff", async () => {
      spawn?.restore();
      spawn = stubSpawnScript((command) => {
        const at = command.indexOf("-f");
        const file = at === -1 ? undefined : command[at + 1];
        if (file !== undefined) writeFileSync(file, MANIFEST.replace("name: api", "name: other"));
        if (command.includes("--dry-run=server")) return { stdout: json(world.planned) };
        return { stdout: json(world.live) };
      });
      await expect(apply()).rejects.toThrow("the manifest file changed before the apply");
      expect(realApplies(spawn)).toEqual([]);
    });

    it("reports an applied set that differs from the scan, naming both sets", async () => {
      world.applyOut = "deployment.apps/other\n";
      kubectl();
      await expect(apply()).rejects.toThrow(
        /applied and reported different objects.*kubectl: deployment.apps\/other; scan: deployment.apps\/api/,
      );
    });

    it("an approved plan for one namespace or context cannot be replayed in another", async () => {
      const stub = kubectl();
      await expect(apply({ ...APPLY_ARGS, namespace: "other" })).rejects.toThrow(
        "manifest does not match the approved hash",
      );
      // A plan hashed under another context (here the retired v1 shape too) is not this cluster's.
      await expect(
        apply({ ...APPLY_ARGS, planSha256: planHash("elsewhere", "shop", MANIFEST) }),
      ).rejects.toThrow("manifest does not match the approved hash");
      await expect(apply({ ...APPLY_ARGS, context: "elsewhere" })).rejects.toThrow(
        "context does not match the configured context",
      );
      expect(stub.calls).toEqual([]);
    });

    it("throws kubectl's exit code and stderr from the real apply", async () => {
      world.applyCode = 1;
      world.applyErr = "conflict";
      kubectl();
      // The diff hash must match first.
      const planned = await plan();
      await expect(
        apply({
          ...PLAN_ARGS,
          planSha256: planned["planSha256"],
          diffSha256: planned["diffSha256"],
        }),
      ).rejects.toThrow("kubectl exited 1: conflict");
    });

    it("a manifest that does not hash to the approved value spawns nothing", async () => {
      const stub = kubectl();
      const edited = MANIFEST.replace("name: api", "name: api2");
      await expect(apply({ ...APPLY_ARGS, manifest: edited })).rejects.toThrow(
        "manifest does not match the approved hash",
      );
      await expect(apply({ ...APPLY_ARGS, planSha256: "0".repeat(64) })).rejects.toThrow(
        "manifest does not match the approved hash",
      );
      // The hash is of the bytes: a different line ending is a different manifest.
      await expect(
        apply({ ...APPLY_ARGS, manifest: MANIFEST.replaceAll("\n", "\r\n") }),
      ).rejects.toThrow("manifest does not match the approved hash");
      expect(stub.calls).toEqual([]);
    });

    it("refuses a missing or malformed hash, before any spawn", async () => {
      const stub = kubectl();
      for (const planSha256 of [SHA.toUpperCase(), SHA.slice(1), `${SHA}0`, "", "zz"]) {
        await expect(apply({ ...APPLY_ARGS, planSha256 })).rejects.toThrow();
      }
      for (const diffSha of [UPDATE_DIFF_SHA.toUpperCase(), UPDATE_DIFF_SHA.slice(1), "", "zz"]) {
        await expect(apply({ ...APPLY_ARGS, diffSha256: diffSha })).rejects.toThrow();
      }
      const { diffSha256: _omitted, ...withoutDiff } = APPLY_ARGS;
      await expect(apply(withoutDiff)).rejects.toThrow();
      const { context: _c, ...withoutContext } = APPLY_ARGS;
      await expect(apply(withoutContext)).rejects.toThrow();
      expect(stub.calls).toEqual([]);
    });

    it("spawns nothing for a manifest the scanner refuses, even with a matching hash", async () => {
      const stub = kubectl();
      const bad = "apiVersion: v1\nkind: Namespace\nmetadata:\n  name: x\n";
      await expect(
        apply({
          ...APPLY_ARGS,
          manifest: bad,
          planSha256: planHash(CTX, "shop", bad),
        }),
      ).rejects.toThrow(/not on the namespaced allowlist/);
      expect(stub.calls).toEqual([]);
    });

    it("refuses an oversize manifest before any spawn", async () => {
      const stub = kubectl();
      const manifest = `# ${"é".repeat(140_000)}\n${MANIFEST}`;
      await expect(apply({ ...APPLY_ARGS, manifest })).rejects.toThrow(
        "manifest is larger than 262144 bytes",
      );
      expect(stub.calls).toEqual([]);
    });
  });

  describe("standalone mode", () => {
    beforeEach(() => {
      resetConnectorModeForTests();
      setConnectorMode("standalone");
    });

    it("refuseBefore stops a refused manifest or a wrong hash before the prompt, and the audit says refused", async () => {
      const stub = kubectl();
      const auditDir = mkdtempSync(join(tmpdir(), "k8s-audit-"));
      const auditLog = join(auditDir, "audit.jsonl");
      try {
        await withEnv(
          { NIMBUS_MCP_KUBERNETES_WRITE_SCOPE: "namespace:shop", NIMBUS_MCP_AUDIT_LOG: auditLog },
          async () => {
            const cap = captureStandaloneTools(registerKubernetesTools, { elicitation: true });
            const bad = "apiVersion: v1\nkind: Namespace\nmetadata:\n  name: x\n";
            const res = (await cap.tools.callJson("k8s_manifest_apply", {
              ...APPLY_ARGS,
              manifest: bad,
              planSha256: planHash(CTX, "shop", bad),
            })) as { ok: boolean; error: string };
            expect(res.ok).toBe(false);
            expect(res.error).toMatch(/not on the namespaced allowlist/);
            const wrong = (await cap.tools.callJson("k8s_manifest_apply", {
              ...APPLY_ARGS,
              planSha256: "0".repeat(64),
            })) as { ok: boolean; error: string };
            expect(wrong.error).toBe("manifest does not match the approved hash");
            const other = (await cap.tools.callJson("k8s_manifest_apply", {
              ...APPLY_ARGS,
              context: "elsewhere",
            })) as { ok: boolean; error: string };
            expect(other.error).toBe("context does not match the configured context");
            expect(cap.prompts).toEqual([]);
          },
        );
        expect(readFileSync(auditLog, "utf8")).toContain("refused");
      } finally {
        rmSync(auditDir, { recursive: true, force: true });
      }
      expect(stub.calls).toEqual([]);
    });

    it("an approved apply records the context, namespace, hashes and scanned objects as its pre-state", async () => {
      kubectl();
      const run = await approvedStandaloneWrite(
        registerKubernetesTools,
        { NIMBUS_MCP_KUBERNETES_WRITE_SCOPE: "namespace:shop" },
        "k8s_manifest_apply",
        APPLY_ARGS,
      );
      expect(run.answer).toMatchObject({ ok: true, status: "applied" });
      expect(run.audit.find((e) => e.outcome === "executed")?.detail["preState"]).toEqual({
        context: CTX,
        namespace: "shop",
        planSha256: SHA,
        diffSha256: UPDATE_DIFF_SHA,
        objects: [{ apiVersion: "apps/v1", kind: "Deployment", name: "api" }],
      });
    });

    it("an apply out of scope is refused without a prompt or a spawn", async () => {
      const stub = kubectl();
      await withEnv({ NIMBUS_MCP_KUBERNETES_WRITE_SCOPE: "namespace:other" }, async () => {
        const cap = captureStandaloneTools(registerKubernetesTools, { elicitation: true });
        const res = (await cap.tools.callJson("k8s_manifest_apply", APPLY_ARGS)) as {
          ok: boolean;
          error: string;
        };
        expect(res.error).toContain("out of scope: namespace:shop");
        expect(cap.prompts).toEqual([]);
      });
      expect(stub.calls).toEqual([]);
    });

    it("plan out of scope is refused; in scope it runs and is audited as prepared", async () => {
      const stub = kubectl();
      const auditDir = mkdtempSync(join(tmpdir(), "k8s-audit-"));
      const auditLog = join(auditDir, "audit.jsonl");
      try {
        await withEnv({ NIMBUS_MCP_KUBERNETES_WRITE_SCOPE: "namespace:other" }, async () => {
          const cap = captureStandaloneTools(registerKubernetesTools, { elicitation: false });
          expect(cap.tools.names()).toContain("k8s_manifest_plan");
          const res = (await cap.tools.callJson("k8s_manifest_plan", PLAN_ARGS)) as {
            ok: boolean;
            error: string;
          };
          expect(res.ok).toBe(false);
          expect(res.error).toContain("out of scope: namespace:shop");
        });
        expect(stub.calls).toEqual([]);
        await withEnv(
          { NIMBUS_MCP_KUBERNETES_WRITE_SCOPE: "namespace:shop", NIMBUS_MCP_AUDIT_LOG: auditLog },
          async () => {
            const cap = captureStandaloneTools(registerKubernetesTools, { elicitation: false });
            const res = (await cap.tools.callJson("k8s_manifest_plan", PLAN_ARGS)) as {
              planSha256: string;
            };
            expect(res.planSha256).toBe(SHA);
          },
        );
        expect(readFileSync(auditLog, "utf8")).toContain("prepared");
      } finally {
        rmSync(auditDir, { recursive: true, force: true });
      }
    });
  });
});
