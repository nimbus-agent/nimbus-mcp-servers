/**
 * The servers, the client and the environment the consent kit's tests share. Under `scripts/`
 * because everything under `shared/` but a test file is published.
 */

import { afterAll, afterEach } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { McpListResult } from "@nimbus-dev/sdk/connector-kit";
import { z } from "zod";

import { createWriteToolRegistrar, type GatewayConsentServer } from "../shared/consent-kit.ts";
import { createLayerServer, type LayerServer } from "../shared/layer-server.ts";
import { isRefusalText } from "./refusal-text.ts";

export type Registered = { name: string };

/**
 * The upstream-shaped server a GATEWAY-mode connector registers on. The kit asks it nothing about
 * the client: in gateway mode the gateway's executor is the gate.
 */
export function gatewayServer(): GatewayConsentServer & { registered: Registered[] } {
  const registered: Registered[] = [];
  return {
    registered,
    registerTool: (name: string) => {
      registered.push({ name });
      return { disable: () => undefined };
    },
    tool: () => undefined,
    sendLoggingMessage: () => Promise.resolve(),
  };
}

export const schema = z.object({ branch: z.string() });

/**
 * The registrar reads these at construction, and the helpers below set them per case.
 */
const KIT_ENV = ["NIMBUS_MCP_TEST_WRITE_SCOPE", "NIMBUS_MCP_WRITE_BUDGET", "NIMBUS_MCP_AUDIT_LOG"];
const savedKitEnv = new Map(KIT_ENV.map((k) => [k, process.env[k]]));
export const tempDirs: string[] = [];

/**
 * Restore the kit's environment after every case, and remove the temp directories after the last:
 * bun runs many test files in ONE process, and an audit-log path left behind would collect the
 * audit entries of every later file's standalone writes. Each test file that uses these calls it.
 */
export function restoreKitEnvAfterEach(): void {
  afterEach(() => {
    for (const [key, value] of savedKitEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  afterAll(async () => {
    await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
  });
}

export async function tempAuditPath(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "nimbus-consent-"));
  tempDirs.push(dir);
  return join(dir, "audit.jsonl");
}

export function ok(): McpListResult {
  return { content: [{ type: "text" as const, text: "{}" }] };
}

export function cfgFor() {
  return {
    mutates: "repo.branch.delete",
    recoverable: false,
    capturePreState: () => Promise.resolve({ sha: "abc" }),
    scopeTargetOf: (a: { branch: string }) => ({ kind: "repo", value: a.branch }),
  };
}

export type Elicit = (p: { message: string }) => Promise<{
  action: "accept" | "decline" | "cancel";
  content?: Record<string, unknown>;
}>;

export type Handler = (args: unknown) => Promise<McpListResult>;

/**
 * The real standalone server, plus a client for it. `captured` and `handlers` CALL a tool the way
 * a client does: `tools/call` on a real connection of the MCP layer, opened with `initialize`
 * (the legacy era), with the `elicitation/create` request a write's consent raises answered by
 * `elicit`. So every case below runs the whole flow: the prompt, the sealed state, the nonce.
 *
 * A call REJECTS with the server's own text when the tool failed or the request was refused as a
 * protocol error, which is what the cases assert on.
 */
export type FakeServer = LayerServer & {
  /** Calls the tool registered last. */
  captured: Handler | undefined;
  /** Calls a registered tool by name. */
  handlers: Map<string, Handler>;
  /** How many consent prompts the client was sent. */
  prompts: { count: number };
  /** The tools this client is listed now. */
  listed: () => string[];
  onUnregister?: () => void;
  /** Kept so the cases read as before: on this server nothing waits for a handshake. */
  handshake: () => void;
  /** Where `registerAndGet` and `kit` send the second channel of a record (the `notify` seam). */
  sendLoggingMessage: (p: { level: string; data: unknown }) => Promise<void>;
};

type Wire = {
  id?: unknown;
  method?: string;
  params?: { message?: string };
  result?: McpListResult & { isError?: boolean };
  error?: { code: number; message: string };
};

/** A client that can be asked for consent. */
const CAN_ELICIT: Record<string, unknown> = { elicitation: {} };

export function serverWith(
  elicit: Elicit,
  capabilities: Record<string, unknown> = CAN_ELICIT,
): FakeServer {
  const real = createLayerServer({ name: "consent-kit-test", version: "0" });
  const waiting = new Map<number, (answer: Wire) => void>();
  let nextId = 1;
  const connection = real.layer.connect((message) => {
    const wire = message as unknown as Wire;
    if (wire.method !== undefined) {
      // The server asking the client: a consent prompt.
      srv.prompts.count += 1;
      elicit({ message: wire.params?.message ?? "" }).then(
        (result) => void connection.receive({ jsonrpc: "2.0", id: wire.id, result }),
        (e: unknown) =>
          void connection.receive({
            jsonrpc: "2.0",
            id: wire.id,
            error: { code: -32000, message: e instanceof Error ? e.message : String(e) },
          }),
      );
      return;
    }
    if (typeof wire.id !== "number") return;
    waiting.get(wire.id)?.(wire);
    waiting.delete(wire.id);
  });
  const request = (method: string, params: Record<string, unknown>): Promise<Wire> => {
    const id = nextId;
    nextId += 1;
    return new Promise((resolve, reject) => {
      waiting.set(id, resolve);
      connection.receive({ jsonrpc: "2.0", id, method, params }).catch(reject);
    });
  };
  let opened: Promise<unknown> | undefined;
  const callTool = async (name: string, args: unknown): Promise<McpListResult> => {
    opened ??= request("initialize", { protocolVersion: "2025-11-25", capabilities });
    await opened;
    const answered = await request("tools/call", { name, arguments: args });
    if (answered.error !== undefined) {
      throw new Error(`MCP error ${String(answered.error.code)}: ${answered.error.message}`);
    }
    if (answered.result === undefined) throw new Error("the call was not answered");
    if (answered.result.isError === true) {
      const first = answered.result.content[0];
      if (isRefusalText(first?.text)) return answered.result;
      throw new Error(first?.type === "text" ? first.text : "the tool failed");
    }
    return answered.result;
  };
  const srv: FakeServer = {
    ...real,
    captured: undefined,
    handlers: new Map(),
    prompts: { count: 0 },
    listed: () => real.toolsFor("list", { clientCapabilities: capabilities }).map((t) => t.name),
    registerTool: (name, config, cb) => {
      const handle = real.registerTool(name, config, cb);
      const call: Handler = (args) => callTool(name, args);
      srv.captured = call;
      srv.handlers.set(name, call);
      return {
        disable: () => {
          handle.disable();
          srv.onUnregister?.();
        },
      };
    },
    handshake: () => undefined,
    sendLoggingMessage: () => Promise.resolve(),
  };
  return srv;
}

/** The registrar config every standalone case uses, with records sent on to `srv`. */
export function kitConfig(srv: FakeServer) {
  return {
    connector: "github",
    scopeEnv: "NIMBUS_MCP_TEST_WRITE_SCOPE",
    scopeKinds: ["repo"],
    notify: (tool: string, outcome: string) =>
      srv.sendLoggingMessage({
        level: outcome === "executed" ? "info" : "warning",
        data: { connector: "github", tool, outcome },
      }),
  };
}

/** Register one write tool and hand back the WRAPPED handler the client would call. */
export function registerAndGet(
  srv: FakeServer,
  handler: () => Promise<McpListResult>,
  opts: {
    scope?: string | undefined;
    budget?: number;
    auditLog?: string;
    refuseBefore?: (a: { branch: string }) => string | undefined;
  } = {},
): (args: { branch: string }) => Promise<McpListResult> {
  // `"scope" in opts` distinguishes an OMITTED scope (default to a permissive one, so consent
  // cases are not accidentally testing the scope gate) from an explicitly `undefined` one, which
  // is how the empty-scope case asks for a genuinely unset allow-list.
  const scope = "scope" in opts ? opts.scope : "repo:acme/api";
  process.env["NIMBUS_MCP_TEST_WRITE_SCOPE"] = scope ?? "";
  process.env["NIMBUS_MCP_WRITE_BUDGET"] = String(opts.budget ?? 10);
  if (opts.auditLog !== undefined) process.env["NIMBUS_MCP_AUDIT_LOG"] = opts.auditLog;
  else delete process.env["NIMBUS_MCP_AUDIT_LOG"];

  const reg = createWriteToolRegistrar(srv, kitConfig(srv));
  reg(
    "github_branch_delete",
    {
      mutates: "repo.branch.delete",
      recoverable: false,
      capturePreState: () => Promise.resolve({ sha: "abc" }),
      scopeTargetOf: (a: { branch: string }) => ({ kind: "repo", value: a.branch }),
      ...(opts.refuseBefore === undefined ? {} : { refuseBefore: opts.refuseBefore }),
    },
    "Delete a branch.",
    z.object({ branch: z.string() }),
    handler,
  );
  const cb = srv.captured;
  if (cb === undefined) throw new Error("tool was not registered");
  return (args) => cb(args);
}
