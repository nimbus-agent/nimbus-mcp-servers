/**
 * What a standalone client is told about each tool (`annotations` in `tools/list`).
 *
 * No tool carried any, so a client that approves read-only tools on its own, or labels the ones
 * that cannot be undone, had nothing to go on: 442 reads looked the same as 190 writes.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { z } from "zod";
import { surfaces } from "../scripts/connector-tool-contract/surfaces.ts";
import {
  kitConfig,
  ok,
  restoreKitEnvAfterEach,
  schema,
  serverWith,
} from "../scripts/consent-kit-fixtures.ts";
import { resetConnectorModeForTests, setConnectorMode } from "./connector-mode.ts";
import { createPrepareToolRegistrar, createWriteToolRegistrar } from "./consent-kit.ts";
import { createLayerServer, type LayerServer } from "./layer-server.ts";
import { createRegisterSimpleTool, createZodToolRegistrar } from "./mcp-tool-kit.ts";

restoreKitEnvAfterEach();

const CAN_PROMPT = { clientCapabilities: { elicitation: {} } };

/** Each registered tool's annotations, by name, as `tools/list` would send them. */
function annotationsOf(server: LayerServer): Record<string, unknown> {
  return Object.fromEntries(
    server.toolsFor("call", CAN_PROMPT).map((tool) => [tool.name, tool.annotations]),
  );
}

describe("tool annotations on the standalone server", () => {
  beforeEach(() => {
    resetConnectorModeForTests();
    setConnectorMode("standalone");
  });
  afterEach(() => {
    resetConnectorModeForTests();
  });

  test("a tool registered through the read registrar is marked read-only", () => {
    const server = createLayerServer({ name: "t", version: "0" });
    const reg = createZodToolRegistrar(createRegisterSimpleTool(server));
    reg("svc_list", "List things.", z.object({}), () => Promise.resolve(ok()));
    server.tool("svc_get", "Get a thing.", {}, () => ok());
    expect(annotationsOf(server)).toEqual({
      svc_list: { readOnlyHint: true },
      svc_get: { readOnlyHint: true },
    });
  });

  test("a write that cannot be undone is marked as a destructive write", () => {
    const server = serverWith(() => Promise.resolve({ action: "accept" }));
    const registerWrite = createWriteToolRegistrar(server, kitConfig(server));
    registerWrite(
      "github_branch_delete",
      {
        mutates: "repo.branch.delete",
        recoverable: false,
        capturePreState: () => Promise.resolve({ sha: "abc" }),
        scopeTargetOf: (a: { branch: string }) => ({ kind: "repo", value: a.branch }),
      },
      "Delete a branch.",
      schema,
      () => Promise.resolve(ok()),
    );
    expect(annotationsOf(server)).toEqual({
      github_branch_delete: { readOnlyHint: false, destructiveHint: true },
    });
  });

  test("a write that can be undone is marked as a write, and nothing is claimed about harm", () => {
    const server = serverWith(() => Promise.resolve({ action: "accept" }));
    const registerWrite = createWriteToolRegistrar(server, kitConfig(server));
    registerWrite(
      "github_issue_label",
      {
        mutates: "issue.label",
        recoverable: true,
        scopeTargetOf: (a: { branch: string }) => ({ kind: "repo", value: a.branch }),
      },
      "Label an issue.",
      schema,
      () => Promise.resolve(ok()),
    );
    expect(annotationsOf(server)).toEqual({ github_issue_label: { readOnlyHint: false } });
  });

  test("a prepare tool is not called read-only: it may leave a plan behind", () => {
    const server = serverWith(() => Promise.resolve({ action: "accept" }));
    const registerPrepare = createPrepareToolRegistrar(server, kitConfig(server));
    registerPrepare(
      "iac_terraform_plan",
      { scopeTargetOf: (a: { branch: string }) => ({ kind: "repo", value: a.branch }) },
      "Plan.",
      schema,
      () => Promise.resolve(ok()),
    );
    expect(annotationsOf(server)).toEqual({ iac_terraform_plan: { readOnlyHint: false } });
  });

  test("annotations a caller passes to registerTool are kept as they are", () => {
    const server = createLayerServer({ name: "t", version: "0" });
    server.registerTool("svc_x", { annotations: { idempotentHint: true } }, () => ok());
    expect(annotationsOf(server)).toEqual({ svc_x: { idempotentHint: true } });
  });
});

/**
 * A name that says the tool changes something. A tool marked read-only whose name matches must
 * be listed in READS_WITH_A_WRITE_WORD with the reason it only reads, so a write registered
 * through the read registrar by mistake cannot be announced as safe.
 */
const WRITE_WORD =
  /(^|_)(create|update|delete|remove|set|send|post|write|append|add|apply|run|trigger|restart|rollback|merge|close|reopen|assign|approve|resolve|ack|acknowledge|invalidate|refresh|reconcile|scale|cancel|retry|rerun|promote|deploy|publish|enable|disable|pause|resume|archive|move|rename|upload|invite|revoke|rotate|snooze|mute|comment|reply|transition|toggle|edit|patch|put|kill|stop|start|silence|unsilence|execute|import|restore|purge|reset)(_|$)/;

const READS_WITH_A_WRITE_WORD: Readonly<Record<string, string>> = {
  confluence_comment_list: "lists comments; `comment` is the thing listed",
  notion_comment_list: "lists comments; `comment` is the thing listed",
  gcp_cloud_run_service_list: "lists services; `run` is part of the product name Cloud Run",
  github_ci_run_get: "gets a CI run; `run` is the thing read",
  gha_run_list: "lists workflow runs; `run` is the thing listed",
  gha_run_get: "gets a workflow run; `run` is the thing read",
  gha_run_jobs: "lists a workflow run's jobs",
  gha_run_log: "reads a workflow run's log",
  netlify_deploy_list: "lists deploys; `deploy` is the thing listed",
};

describe("every connector's tools", () => {
  beforeEach(() => {
    resetConnectorModeForTests();
    setConnectorMode("standalone");
  });
  afterEach(() => {
    resetConnectorModeForTests();
  });

  /** The annotations of every tool `id` registers on a standalone server. */
  function registered(register: (a: never, b: never) => void): Record<string, unknown> {
    for (const serverFirst of [false, true]) {
      const server = createLayerServer({ name: "t", version: "0" });
      const reg = createZodToolRegistrar(createRegisterSimpleTool(server));
      try {
        register((serverFirst ? server : reg) as never, server as never);
        return annotationsOf(server);
      } catch {
        // The other argument shape, or a connector that needs configuration to register.
      }
    }
    return {};
  }

  test("each says whether it only reads, and no read is named like a write", () => {
    const missing: string[] = [];
    const suspicious: string[] = [];
    const nothingRegistered: string[] = [];
    let seen = 0;
    for (const surface of surfaces) {
      const tools = registered(surface.register as (a: never, b: never) => void);
      if (Object.keys(tools).length === 0) nothingRegistered.push(surface.id);
      for (const [name, annotations] of Object.entries(tools)) {
        seen += 1;
        const hint = (annotations as { readOnlyHint?: unknown } | undefined)?.readOnlyHint;
        if (typeof hint !== "boolean") missing.push(name);
        if (hint === true && WRITE_WORD.test(name) && !(name in READS_WITH_A_WRITE_WORD)) {
          suspicious.push(name);
        }
      }
    }
    // Not looked at here: the four mail connectors the contract test cannot build (apple,
    // fastmail, imap, protonmail), and obsidian, which registers nothing without a vault. They
    // register through the same two registrars, which the cases above cover.
    expect(nothingRegistered).toEqual(["obsidian"]);
    expect(seen).toBeGreaterThan(600);
    expect(missing).toEqual([]);
    expect(suspicious).toEqual([]);
  });
});
