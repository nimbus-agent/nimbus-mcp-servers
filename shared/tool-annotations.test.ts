/**
 * What a standalone client is told about each tool (`annotations` in `tools/list`).
 *
 * No tool carried any, so a client that approves read-only tools on its own, or labels the ones
 * that cannot be undone, had nothing to go on: 442 reads looked the same as 190 writes.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { McpTool } from "@nimbus-dev/sdk/mcp-server";
import { z } from "zod";
import {
  connectorIds,
  surfaces,
  withRegistrationEnv,
} from "../scripts/connector-tool-contract/surfaces.ts";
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

/** Each listed tool's annotations, by name, for a client that can be asked for consent. */
function annotationsOf(server: LayerServer): Record<string, unknown> {
  return Object.fromEntries(
    server.toolsFor("list", CAN_PROMPT).map((tool) => [tool.name, tool.annotations]),
  );
}

/** The annotations in the `tools/list` reply itself, for a client of each protocol era. */
async function sentAnnotations(server: LayerServer, era: "modern" | "initialize") {
  const sent: Array<{ id?: unknown; result?: { tools?: McpTool[] } }> = [];
  const connection = server.layer.connect((m) => sent.push(m as unknown as (typeof sent)[number]));
  const capabilities = CAN_PROMPT.clientCapabilities;
  if (era === "initialize") {
    await connection.receive({
      jsonrpc: "2.0",
      id: 0,
      method: "initialize",
      params: { protocolVersion: "2025-11-25", capabilities },
    });
  }
  const meta = {
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientCapabilities": capabilities,
  };
  const params = era === "modern" ? { _meta: meta } : {};
  await connection.receive({ jsonrpc: "2.0", id: 1, method: "tools/list", params });
  const listed = sent.find((m) => m.id === 1)?.result?.tools ?? [];
  return Object.fromEntries(listed.map((tool) => [tool.name, tool.annotations]));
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

  test.each(["modern", "initialize"] as const)(
    "%s: tools/list sends all three kinds",
    async (era) => {
      const server = serverWith(() => Promise.resolve({ action: "accept" }));
      const registerWrite = createWriteToolRegistrar(server, kitConfig(server));
      const scopeTargetOf = (a: { branch: string }) => ({ kind: "repo", value: a.branch });
      const done = () => Promise.resolve(ok());
      server.tool("svc_get", "Get.", {}, () => ok());
      registerWrite(
        "github_issue_label",
        { mutates: "issue.label", recoverable: true, scopeTargetOf },
        "Label.",
        schema,
        done,
      );
      registerWrite(
        "github_branch_delete",
        {
          mutates: "repo.branch.delete",
          recoverable: false,
          capturePreState: () => Promise.resolve({ sha: "abc" }),
          scopeTargetOf,
        },
        "Delete.",
        schema,
        done,
      );
      expect(await sentAnnotations(server, era)).toEqual({
        svc_get: { readOnlyHint: true },
        github_issue_label: { readOnlyHint: false },
        github_branch_delete: { readOnlyHint: false, destructiveHint: true },
      });
    },
  );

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

  test("a read that runs a program from the folder it is given is not called read-only", () => {
    const server = createLayerServer({ name: "t", version: "0" });
    server.tool("iac_pulumi_preview", "Preview.", {}, () => ok());
    expect(annotationsOf(server)).toEqual({ iac_pulumi_preview: { readOnlyHint: false } });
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
  /(^|_)(create|update|delete|remove|set|send|post|write|append|add|apply|run|trigger|restart|rollback|merge|close|reopen|assign|approve|resolve|ack|acknowledge|invalidate|refresh|reconcile|scale|cancel|retry|rerun|promote|deploy|publish|enable|disable|pause|resume|archive|move|rename|upload|invite|revoke|rotate|snooze|mute|comment|reply|transition|toggle|edit|patch|put|kill|stop|start|silence|unsilence|execute|import|restore|purge|reset|destroy|discard|init|invoke|mark|trash|push|commit|plan|prepare|postpone|dismiss|reactivate|preview|open)(_|$)/;

const READS_WITH_A_WRITE_WORD: Readonly<Record<string, string>> = {
  confluence_comment_list: "lists comments; `comment` is the thing listed",
  notion_comment_list: "lists comments; `comment` is the thing listed",
  gcp_cloud_run_service_list: "lists services; `run` is part of the product name Cloud Run",
  github_commit_get: "gets a commit; `commit` is the thing read",
  github_commit_push: "a stub: it answers NOT_IMPLEMENTED and does nothing",
  github_ci_run_get: "gets a CI run; `run` is the thing read",
  gha_run_list: "lists workflow runs; `run` is the thing listed",
  gha_run_get: "gets a workflow run; `run` is the thing read",
  gha_run_jobs: "lists a workflow run's jobs",
  gha_run_log: "reads a workflow run's log",
  slack_socket_open: "asks Slack for a short-lived socket address; it changes nothing there",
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
        const tools = annotationsOf(server);
        if (Object.keys(tools).length > 0) return tools;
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
    const names: string[] = [];
    for (const surface of surfaces) {
      const tools = withRegistrationEnv(surface.id, () =>
        registered(surface.register as (a: never, b: never) => void),
      );
      if (Object.keys(tools).length === 0) nothingRegistered.push(surface.id);
      for (const [name, annotations] of Object.entries(tools)) {
        names.push(name);
        const hint = (annotations as { readOnlyHint?: unknown } | undefined)?.readOnlyHint;
        if (typeof hint !== "boolean") missing.push(name);
        if (hint === true && WRITE_WORD.test(name) && !(name in READS_WITH_A_WRITE_WORD)) {
          suspicious.push(name);
        }
      }
    }
    // Not looked at here: the mail connectors the contract test cannot build. They register through
    // the same two registrars, which the cases above cover. Any other connector left out fails.
    const looked = [...surfaces.map((s) => s.id), "apple", "fastmail", "imap", "protonmail"];
    expect(looked.sort()).toEqual([...connectorIds()].sort());
    expect(nothingRegistered).toEqual([]);
    for (const name of ["gcal_event_create", "gmail_thread_archive"]) expect(names).toContain(name);
    expect(names.length).toBeGreaterThan(600);
    expect(missing).toEqual([]);
    expect(suspicious).toEqual([]);
  });
});
