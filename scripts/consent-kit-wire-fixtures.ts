/**
 * The registered write, the scripted client and the hooks the consent kit's wire-level tests share.
 * Under `scripts/` because everything under `shared/` but a test file is published.
 */

import { afterAll, afterEach, beforeEach } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { McpListResult } from "@nimbus-dev/sdk/connector-kit";
import { z } from "zod";

import { resetConnectorModeForTests, setConnectorMode } from "../shared/connector-mode.ts";
import { createPrepareToolRegistrar, createWriteToolRegistrar } from "../shared/consent-kit.ts";
import { createLayerServer, type LayerServer } from "../shared/layer-server.ts";

export const MODERN = "2026-07-28";
export const VERSION_KEY = "io.modelcontextprotocol/protocolVersion";
export const CAPS_KEY = "io.modelcontextprotocol/clientCapabilities";
export const CAN_PROMPT = { elicitation: { form: {} } };
export const ACCEPT = { action: "accept", content: { confirm: true } };
export const TOOL = "github_branch_delete";
export const ARGS = { branch: "acme/api" };

export type Reply = {
  id?: unknown;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
};

const KIT_ENV = ["NIMBUS_MCP_TEST_WRITE_SCOPE", "NIMBUS_MCP_WRITE_BUDGET", "NIMBUS_MCP_AUDIT_LOG"];
const savedEnv = new Map(KIT_ENV.map((k) => [k, process.env[k]]));
const tempDirs: string[] = [];
export const realNow = Date.now;

/**
 * Standalone mode for every case, with the kit's environment and the clock restored after it. Each
 * test file that uses these calls it.
 */
export function useStandaloneKit(): void {
  beforeEach(() => {
    resetConnectorModeForTests();
    setConnectorMode("standalone");
  });

  afterEach(() => {
    resetConnectorModeForTests();
    Date.now = realNow;
    for (const [key, value] of savedEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  afterAll(async () => {
    await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
  });
}

export function ok(): McpListResult {
  return { content: [{ type: "text" as const, text: "{}" }] };
}

export type Kit = {
  readonly server: LayerServer;
  readonly log: string;
  /** How many times the mutation ran. */
  readonly ran: () => number;
  /** The audit log, as `outcome` or `outcome:reason`. */
  readonly audit: () => Promise<string[]>;
};

/** One write tool on the standalone server, with a fresh audit log. */
export async function kit(
  opts: { budget?: number; handler?: () => Promise<McpListResult> } = {},
): Promise<Kit> {
  const dir = await mkdtemp(join(tmpdir(), "nimbus-consent-eras-"));
  tempDirs.push(dir);
  const log = join(dir, "audit.jsonl");
  process.env["NIMBUS_MCP_TEST_WRITE_SCOPE"] = "repo:acme/api,repo:acme/web";
  process.env["NIMBUS_MCP_WRITE_BUDGET"] = String(opts.budget ?? 10);
  process.env["NIMBUS_MCP_AUDIT_LOG"] = log;
  const server = createLayerServer({ name: "eras", version: "0" });
  const cfg = {
    connector: "github",
    scopeEnv: "NIMBUS_MCP_TEST_WRITE_SCOPE",
    scopeKinds: ["repo"],
    // The stderr line is the production default; silenced so the test output stays readable.
    notify: () => undefined,
  };
  let ran = 0;
  createWriteToolRegistrar(server, cfg)(
    TOOL,
    {
      mutates: "repo.branch.delete",
      recoverable: false,
      capturePreState: () => Promise.resolve({ sha: "abc" }),
      scopeTargetOf: (a: { branch: string }) => ({ kind: "repo", value: a.branch }),
    },
    "Delete a branch.",
    z.object({ branch: z.string() }),
    opts.handler ??
      (() => {
        ran += 1;
        return Promise.resolve(ok());
      }),
  );
  createPrepareToolRegistrar(server, cfg)(
    "github_commit_prepare",
    { scopeTargetOf: (a: { branch: string }) => ({ kind: "repo", value: a.branch }) },
    "Prepare a commit.",
    z.object({ branch: z.string() }),
    () => Promise.resolve(ok()),
  );
  return {
    server,
    log,
    ran: () => ran,
    audit: async () =>
      (await readFile(log, "utf8").catch(() => ""))
        .trimEnd()
        .split("\n")
        .filter((l) => l !== "")
        .map((l) => {
          const { outcome, detail } = (
            JSON.parse(l) as { entry: { outcome: string; detail: { reason?: string } } }
          ).entry;
          return detail.reason === undefined ? outcome : `${outcome}:${detail.reason}`;
        }),
  };
}

/** A scripted 2026-07-28 client: every request carries its own version and capabilities. */
export function modernClient(
  server: LayerServer,
  capabilities: Record<string, unknown> = CAN_PROMPT,
) {
  const sent: Reply[] = [];
  const connection = server.layer.connect((m) => sent.push(m as unknown as Reply));
  let nextId = 1;
  const request = async (method: string, params: Record<string, unknown>): Promise<Reply> => {
    const id = nextId;
    nextId += 1;
    await connection.receive({
      jsonrpc: "2.0",
      id,
      method,
      params: { ...params, _meta: { [VERSION_KEY]: MODERN, [CAPS_KEY]: capabilities } },
    });
    const reply = sent.find((m) => m.id === id);
    if (reply === undefined) throw new Error(`no answer to ${method}`);
    return reply;
  };
  return {
    sent,
    list: async (): Promise<string[]> =>
      (((await request("tools/list", {})).result?.["tools"] ?? []) as Array<{ name: string }>).map(
        (t) => t.name,
      ),
    call: (args: unknown, extra: Record<string, unknown> = {}, name = TOOL) =>
      request("tools/call", { name, arguments: args, ...extra }),
  };
}

export const textOf = (reply: Reply): string =>
  JSON.stringify((reply.result?.["content"] as unknown[] | undefined) ?? reply.error ?? null);

/** The first call of a write: the server's request for consent, and the state to bring back. */
export async function ask(client: ReturnType<typeof modernClient>, args: unknown = ARGS) {
  const reply = await client.call(args);
  const state = reply.result?.["requestState"];
  if (typeof state !== "string") throw new Error(`no request state: ${JSON.stringify(reply)}`);
  return { reply, state };
}
