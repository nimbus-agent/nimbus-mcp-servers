import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  approvedStandaloneWrite,
  type CapturedTools,
  captureTools,
  refusalSaying,
  type SpawnStub,
  stubSpawn,
  stubSpawnScript,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { registerKubernetesTools } from "../src/tools.ts";
import { CTX, KUBECONFIG_BODY } from "./manifest-fixtures.ts";

let tools: CapturedTools;
let spawn: SpawnStub | undefined;
const saved = new Map<string, string | undefined>();
let kubeDir = "";
let kubeSource = "";

/** Answer every kubectl call with this reply, replacing any stub already installed. */
function cli(reply: { stdout?: string; stderr?: string; exitCode?: number }): SpawnStub {
  spawn?.restore();
  spawn = stubSpawn(reply);
  return spawn;
}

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

const WRITES: readonly {
  readonly tool: string;
  readonly args: Record<string, unknown>;
  readonly argv: readonly string[];
}[] = [
  {
    tool: "k8s_rollout_restart",
    args: { context: CTX, namespace: "default", resourceType: "deployment", name: "api" },
    argv: ["kubectl", "--context", CTX, "rollout", "restart", "deployment", "api", "-n", "default"],
  },
  {
    tool: "k8s_pod_delete",
    args: { context: CTX, namespace: "prod", podName: "api-1" },
    argv: ["kubectl", "--context", CTX, "delete", "pod", "api-1", "-n", "prod"],
  },
  {
    tool: "k8s_deployment_scale",
    args: { context: CTX, namespace: "prod", deploymentName: "api", replicas: 0 },
    argv: ["kubectl", "--context", CTX, "scale", "deployment", "api", "-n", "prod", "--replicas=0"],
  },
];

describe("kubernetes write tools", () => {
  for (const { tool, args, argv } of WRITES) {
    it(`${tool} runs exactly its kubectl command and reports ok`, async () => {
      const stub = cli({ stdout: "" });
      expect(await tools.callJson(tool, args)).toEqual({ ok: true });
      expect(stub.calls.map((c) => c.command)).toEqual([[...argv]]);
      // A private copy, never the owner's own file.
      expect(stub.calls[0]?.env["KUBECONFIG"]).not.toBe(kubeSource);
    });

    it(`${tool} throws kubectl's exit code and stderr`, async () => {
      cli({ exitCode: 2, stderr: "forbidden" });
      await expect(tools.call(tool, args)).rejects.toThrow("kubectl exited 2: forbidden");
    });

    it(`${tool} refuses before running anything without KUBECONFIG`, async () => {
      const stub = cli({ stdout: "" });
      delete process.env["KUBECONFIG"];
      await expect(tools.call(tool, args)).rejects.toThrow("KUBECONFIG env must be set");
      expect(stub.calls).toEqual([]);
    });
  }

  for (const { tool, args } of WRITES) {
    it(`${tool} requires context and namespace`, async () => {
      const stub = cli({ stdout: "" });
      for (const missing of ["context", "namespace"]) {
        const partial = { ...args };
        delete partial[missing];
        await expect(tools.call(tool, partial)).rejects.toThrow();
      }
      expect(stub.calls).toEqual([]);
    });

    it(`${tool} refuses a context that is not the configured one, before kubectl runs`, async () => {
      const stub = cli({ stdout: "" });
      await expect(tools.call(tool, { ...args, context: "staging" })).rejects.toThrow(
        "context does not match the configured context",
      );
      expect(stub.calls).toEqual([]);
    });
  }
});

describe("the effective context", () => {
  const ARGS = { context: "from-kubeconfig", namespace: "prod", podName: "p" };

  it("is kubectl config current-context when KUBE_CONTEXT is unset, and is then passed as --context", async () => {
    delete process.env["KUBE_CONTEXT"];
    spawn?.restore();
    spawn = stubSpawnScript((command) =>
      command.includes("current-context") ? { stdout: "from-kubeconfig\n" } : { stdout: "" },
    );
    await tools.call("k8s_pod_delete", ARGS);
    expect(spawn.calls.map((c) => c.command)).toEqual([
      ["kubectl", "config", "current-context"],
      ["kubectl", "--context", "from-kubeconfig", "delete", "pod", "p", "-n", "prod"],
    ]);
  });

  it("a given context must equal it, else nothing is deleted", async () => {
    delete process.env["KUBE_CONTEXT"];
    spawn?.restore();
    spawn = stubSpawnScript(() => ({ stdout: "from-kubeconfig\n" }));
    await expect(tools.call("k8s_pod_delete", { ...ARGS, context: "other" })).rejects.toThrow(
      "context does not match the configured context",
    );
    expect(spawn.calls).toHaveLength(1);
  });

  it("fails closed when kubectl cannot say, or says nothing, or says something odd", async () => {
    delete process.env["KUBE_CONTEXT"];
    for (const reply of [
      { exitCode: 1, stderr: "no config" },
      { stdout: "  \n" },
      { stdout: "--kubeconfig=/x\n" },
      { stdout: "a\nb\n" },
    ]) {
      const stub = cli(reply);
      await expect(tools.call("k8s_pod_delete", ARGS)).rejects.toThrow();
      expect(stub.calls).toHaveLength(1);
    }
  });

  it("KUBE_CONTEXT wins and costs no extra kubectl call", async () => {
    const stub = cli({ stdout: "" });
    await tools.call("k8s_pod_delete", { ...ARGS, context: CTX });
    expect(stub.calls).toHaveLength(1);
  });

  it("applies to the reads too, where a given context is optional", async () => {
    const stub = cli({ stdout: "{}" });
    await tools.call("k8s_pod_list", {});
    await tools.call("k8s_pod_list", { context: CTX });
    await expect(tools.call("k8s_pod_list", { context: "x" })).rejects.toThrow(
      "context does not match the configured context",
    );
    expect(stub.calls.map((c) => c.command.slice(0, 3))).toEqual([
      ["kubectl", "--context", CTX],
      ["kubectl", "--context", CTX],
    ]);
  });
});

describe("k8s_pod_delete's audited pre-state (standalone mode)", () => {
  beforeEach(() => {
    resetConnectorModeForTests();
    setConnectorMode("standalone");
  });

  /** Delete `args`' pod as an approved write under `scope`; return what its audit recorded. */
  async function approvedDelete(scope: string, args: Record<string, unknown>) {
    cli({ stdout: "" });
    const run = await approvedStandaloneWrite(
      registerKubernetesTools,
      { NIMBUS_MCP_KUBERNETES_WRITE_SCOPE: scope },
      "k8s_pod_delete",
      args,
    );
    expect(run.answer).toEqual({ ok: true });
    return {
      preState: run.audit.find((e) => e.outcome === "executed")?.detail["preState"],
      chain: run.chain,
    };
  }

  it("records the context and namespace the pod was deleted from", async () => {
    const { preState, chain } = await approvedDelete("namespace:shop", {
      context: CTX,
      namespace: "shop",
      podName: "web-1",
    });
    expect(spawn?.calls[0]?.command).toEqual([
      "kubectl",
      "--context",
      CTX,
      "delete",
      "pod",
      "web-1",
      "-n",
      "shop",
    ]);
    expect(preState).toEqual({ context: CTX, namespace: "shop", podName: "web-1" });
    // requested, accepted, executed — and the chain over them intact.
    expect(chain).toEqual({ ok: true, count: 3 });
  });
});

describe("kubernetes refuses an argument that is not a plain value, before kubectl runs", () => {
  // kubectl reads a positional that starts with "-" as a flag, so a pod named
  // --kubeconfig=<path> would point it at a kubeconfig whose exec credential plugin runs a command.
  // The namespace is the value of -n and so cannot be read that way; it is held to the same rule.
  const SMUGGLED = "--kubeconfig=/tmp/attacker-kubeconfig";
  const DASH = 'must not start with "-"';
  const CONTROL = "must not contain control characters";
  const BASE = { context: CTX, namespace: "default" };
  const CASES: readonly (readonly [string, Record<string, unknown>, string])[] = [
    ["k8s_rollout_restart", { ...BASE, resourceType: SMUGGLED, name: "api" }, DASH],
    ["k8s_rollout_restart", { ...BASE, resourceType: "deployment", name: SMUGGLED }, DASH],
    ["k8s_pod_delete", { ...BASE, podName: SMUGGLED }, DASH],
    ["k8s_deployment_scale", { ...BASE, deploymentName: SMUGGLED, replicas: 1 }, DASH],
    ["k8s_pod_delete", { context: CTX, namespace: SMUGGLED, podName: "api-1" }, DASH],
    ["k8s_pod_delete", { context: SMUGGLED, namespace: "default", podName: "api-1" }, DASH],
    ["k8s_pod_list", { namespace: SMUGGLED }, DASH],
    ["k8s_pod_list", { context: SMUGGLED }, DASH],
    ["k8s_pod_delete", { ...BASE, podName: "api-1\napi-2" }, CONTROL],
  ];

  for (const [tool, args, refusal] of CASES) {
    it(`${tool} refuses ${JSON.stringify(args)}`, async () => {
      const stub = cli({ stdout: "" });
      await expect(tools.call(tool, args)).rejects.toThrow(refusalSaying(refusal));
      expect(stub.calls).toEqual([]);
    });
  }
});

describe("kubernetes list tools", () => {
  it("k8s_pod_list asks kubectl for JSON and returns it", async () => {
    const stub = cli({ stdout: '{"items":[{"metadata":{"name":"p"}}]}' });
    expect(await tools.callJson("k8s_pod_list", { namespace: "kube-system" })).toEqual({
      items: [{ metadata: { name: "p" } }],
    });
    expect(stub.calls[0]?.command).toEqual([
      "kubectl",
      "--context",
      CTX,
      "get",
      "pods",
      "-n",
      "kube-system",
      "-o",
      "json",
    ]);
  });

  it("an empty answer is reported as an empty object", async () => {
    cli({ stdout: "" });
    expect(await tools.callJson("k8s_event_list", {})).toEqual({});
  });

  it("throws kubectl's exit code and stderr", async () => {
    cli({ exitCode: 1, stderr: "no route" });
    await expect(tools.call("k8s_deployment_list", {})).rejects.toThrow(
      "kubectl exited 1: no route",
    );
  });
});

describe("kubernetes runs every kubectl call on a private kubeconfig", () => {
  it("the child sees a copy with the source's content, removed afterwards; the source is untouched", async () => {
    let seenPath = "";
    let seenContent = "";
    spawn?.restore();
    spawn = stubSpawn({
      stdout: "{}",
      onSpawn: () => undefined,
    });
    const original = (Bun as { spawn: unknown }).spawn as (
      c: string[],
      o: { env: Record<string, string> },
    ) => unknown;
    (Bun as { spawn: unknown }).spawn = (c: string[], o: { env: Record<string, string> }) => {
      seenPath = o.env["KUBECONFIG"] ?? "";
      seenContent = readFileSync(seenPath, "utf8");
      writeFileSync(seenPath, "changed by the child");
      return original(c, o);
    };
    await tools.call("k8s_pod_list", {});
    expect(seenPath).not.toBe(kubeSource);
    expect(seenContent).toBe(KUBECONFIG_BODY);
    expect(existsSync(seenPath)).toBe(false);
    expect(readFileSync(kubeSource, "utf8")).toBe(KUBECONFIG_BODY);
  });

  it("removes the copy when kubectl fails", async () => {
    const stub = cli({ exitCode: 1, stderr: "boom" });
    await expect(tools.call("k8s_pod_list", {})).rejects.toThrow("boom");
    expect(existsSync(stub.calls[0]?.env["KUBECONFIG"] ?? kubeSource)).toBe(false);
  });

  it("refuses a KUBECONFIG that names a list, before anything runs", async () => {
    const stub = cli({ stdout: "" });
    process.env["KUBECONFIG"] = [kubeSource, kubeSource].join(
      process.platform === "win32" ? ";" : ":",
    );
    await expect(tools.call("k8s_pod_list", {})).rejects.toThrow(/more than one file/);
    expect(stub.calls).toEqual([]);
  });
});

describe("k8s_deployment_get", () => {
  const DEPLOYMENT = JSON.stringify({
    metadata: { name: "api", namespace: "prod", generation: 4 },
    spec: { replicas: 2, template: { spec: { containers: [{ image: "acme/api:1" }] } } },
    status: { readyReplicas: 2, observedGeneration: 4 },
  });

  it("runs kubectl get deployment through kubectlBase() and projects the reply", async () => {
    process.env["KUBE_CONTEXT"] = "staging";
    const stub = cli({ stdout: DEPLOYMENT });
    expect(
      await tools.callJson("k8s_deployment_get", {
        context: "staging",
        namespace: "prod",
        name: "api",
      }),
    ).toEqual({
      name: "api",
      namespace: "prod",
      replicas: 2,
      readyReplicas: 2,
      generation: 4,
      observedGeneration: 4,
      images: ["acme/api:1"],
    });
    expect(stub.calls.map((c) => c.command)).toEqual([
      ["kubectl", "--context", "staging", "get", "deployment", "api", "-n", "prod", "-o", "json"],
    ]);
  });

  it("defaults the namespace to default", async () => {
    const stub = cli({ stdout: DEPLOYMENT });
    await tools.call("k8s_deployment_get", { name: "api" });
    expect(stub.calls[0]?.command).toContain("default");
  });

  it("reports a missing deployment as not found, and any other failure as itself", async () => {
    cli({ exitCode: 1, stderr: 'Error from server (NotFound): deployments.apps "x" not found' });
    await expect(tools.call("k8s_deployment_get", { name: "x" })).rejects.toThrow(
      "deployment not found",
    );
    cli({ exitCode: 1, stderr: "forbidden" });
    await expect(tools.call("k8s_deployment_get", { name: "x" })).rejects.toThrow("forbidden");
  });

  it("refuses a name that kubectl would read as a flag, and a missing KUBECONFIG, before running", async () => {
    const stub = cli({ stdout: DEPLOYMENT });
    await expect(tools.call("k8s_deployment_get", { name: "--kubeconfig=/tmp/x" })).rejects.toThrow(
      refusalSaying('must not start with "-"'),
    );
    delete process.env["KUBECONFIG"];
    await expect(tools.call("k8s_deployment_get", { name: "api" })).rejects.toThrow(
      "KUBECONFIG env must be set",
    );
    expect(stub.calls).toEqual([]);
  });
});
