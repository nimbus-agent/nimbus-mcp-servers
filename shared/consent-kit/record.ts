/** The write scope and the audit/log record both registrars share, and the refusal they answer. */

import { isAbsolute } from "node:path";
import type { McpListResult } from "@nimbus-dev/sdk/connector-kit";

import { type AuditOutcome, appendAuditEntry } from "../audit-chain.ts";
import { messageOf } from "../error-text.ts";
import { parseWriteScope, type ScopeTerm } from "../write-scope.ts";

/** `isError` is what a client counts or colours a failure by; the text says why. */
export function refused(why: string): McpListResult & { isError: true } {
  return {
    content: [{ type: "text", text: JSON.stringify({ ok: false, error: why }) }],
    isError: true,
  };
}

/** What both registrars share: the parsed write scope and the audit/log record. */
export type ConsentContext = {
  readonly scope: readonly ScopeTerm[];
  readonly record: (
    tool: string,
    outcome: AuditOutcome,
    detail: Record<string, unknown>,
  ) => Promise<void>;
};

export type RegistrarConfig = {
  readonly connector: string;
  readonly scopeEnv: string;
  /**
   * Scope kinds this connector accepts. Declared once per connector rather than per tool: the
   * allow-list is parsed at registrar construction, before any tool has registered, so a
   * per-tool declaration would arrive too late to validate the env value.
   */
  readonly scopeKinds: readonly string[];
  /**
   * TEST seam: where the second, non-durable channel of a record goes, in place of the stderr line.
   * Production passes nothing.
   */
  readonly notify?: (tool: string, outcome: AuditOutcome) => Promise<void> | void;
};

/**
 * The non-durable channel of a record: a line on stderr for every record attempted, after the
 * durable one. Only a standalone connector records (the gateway audits the calls it approves
 * itself), and its layer server sends nothing but answers, so there is no client log to write to.
 * stderr is where a stdio server may log: stdout is the protocol channel. Never the parameters.
 */
function stderrLine(connector: string): (tool: string, outcome: AuditOutcome) => void {
  return (tool, outcome) => {
    process.stderr.write(`nimbus-connector ${connector}: ${tool} ${outcome}\n`);
  };
}

/**
 * The scope parse and the record function, built once per registrar. Extracted (not copied) so the
 * write registrar and the prepare registrar cannot drift apart on what a scope term means or on
 * which channels a record reaches.
 */
export function createConsentContext(cfg: RegistrarConfig): ConsentContext {
  const scope = parseWriteScope(process.env[cfg.scopeEnv], cfg.scopeKinds);
  const auditLog = process.env["NIMBUS_MCP_AUDIT_LOG"];
  // A relative path would be read against whatever folder the client started this process in, so
  // the log would move with the client and two servers could keep two logs. Refused at startup,
  // like a write scope that cannot be parsed.
  if (auditLog !== undefined && auditLog !== "" && !isAbsolute(auditLog)) {
    throw new Error("NIMBUS_MCP_AUDIT_LOG must be an absolute path");
  }
  const notify = cfg.notify ?? stderrLine(cfg.connector);

  async function record(
    tool: string,
    outcome: AuditOutcome,
    detail: Record<string, unknown>,
  ): Promise<void> {
    try {
      // Durable channel first: only when the operator configured a path. An append that fails
      // rejects, and every record before the mutation is awaited, so a write whose entry did not
      // land never runs.
      if (auditLog !== undefined && auditLog !== "") {
        await appendAuditEntry(auditLog, {
          ts: new Date().toISOString(),
          connector: cfg.connector,
          tool,
          outcome,
          detail,
        });
      }
    } finally {
      // Then the second channel, told of every record attempted, one whose append failed
      // included. Best effort, and after the durable log: a client that has gone away mid-write
      // must not keep the `executed` or `failed` record of a write that ran out of the log.
      try {
        await notify(tool, outcome);
      } catch {
        // A dead pipe is where this fails; the durable record above is what counts.
      }
    }
  }

  return { scope, record };
}

/**
 * Record that a tool threw, then throw its error on. A tool that threw may still have changed
 * something first. If recording the failure fails too, the tool's own error still leads what the
 * call reports: an audit error alone reads as a call that never started, and so as one that is safe
 * to try again.
 */
export async function recordFailure(
  record: ConsentContext["record"],
  name: string,
  detail: Record<string, unknown>,
  e: unknown,
): Promise<never> {
  try {
    await record(name, "failed", detail);
  } catch (error_) {
    throw new Error(
      `${name} failed: ${messageOf(e)}. Recording that failure also failed: ${messageOf(error_)}`,
      { cause: e },
    );
  }
  throw e;
}
