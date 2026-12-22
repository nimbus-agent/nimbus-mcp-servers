/** The tools a connector registered, captured with their handlers, and the order names sort in. */

import type { McpListResult } from "../../shared/mcp-tool-kit.ts";
import type { ZodToolRegistrar } from "../../shared/run-read-only-mcp-connector.ts";

/**
 * The one ordering used whenever tool names are sorted.
 *
 * Exported rather than inlined because `names()` is compared against a caller's
 * own sorted `*_TOOL_NAMES` in several tests, and two different comparators on
 * the two sides of an equality assertion is precisely the ordering bug a bare
 * `.sort()` invites.
 */
export function byToolName(a: string, b: string): number {
  return a.localeCompare(b);
}

/** One registration, as the connector made it. */
export interface CapturedTool {
  readonly name: string;
  readonly description: string;
  readonly schema: unknown;
  readonly handler: (args: unknown) => Promise<McpListResult>;
}

/** The tools a `register…Tools` call registered, in registration order. */
export class CapturedTools {
  private readonly tools = new Map<string, CapturedTool>();

  add(tool: CapturedTool): void {
    this.tools.set(tool.name, tool);
  }

  /** Registered tool names, sorted — the stable form for an equality assertion. */
  names(): string[] {
    return [...this.tools.keys()].sort(byToolName);
  }

  /**
   * Registered tool names in REGISTRATION order.
   *
   * Distinct from {@link names} on purpose: a `*_TOOL_NAMES` export is written
   * in the order the tools are registered, and several connectors' tests assert
   * that order. Generating the constant from the sorted list rewrote every one
   * of them.
   */
  registrationOrder(): string[] {
    return [...this.tools.keys()];
  }

  /** One captured tool. Throws by name so a typo fails loudly rather than as `undefined`. */
  get(name: string): CapturedTool {
    const tool = this.tools.get(name);
    if (tool === undefined) {
      throw new Error(`tool "${name}" was not registered (have: ${this.names().join(", ")})`);
    }
    return tool;
  }

  /**
   * Invoke a tool the way the MCP server would: validate `args` against the
   * tool's own schema, then hand the PARSED value to the handler.
   *
   * The validation is not incidental. `createZodToolRegistrar` parses before it
   * calls, so a harness that skipped it would let a test pass arguments the
   * real server rejects — and, worse, would make an assertion that a tool
   * REFUSES bad input silently succeed. Athena's `cliArg` guard against argv
   * flag smuggling is exactly such a rule, and it lives only in the schema.
   */
  async call(name: string, args: unknown = {}): Promise<McpListResult> {
    const tool = this.get(name);
    const schema = tool.schema as
      | { safeParse: (v: unknown) => { success: boolean; data?: unknown; error?: Error } }
      | undefined;
    if (typeof schema?.safeParse !== "function") {
      return tool.handler(args);
    }
    const parsed = schema.safeParse(args);
    if (!parsed.success) {
      throw new Error(parsed.error?.message ?? `invalid arguments for "${name}"`);
    }
    return tool.handler(parsed.data);
  }

  /** Invoke a tool and parse the single JSON text block it returned. */
  async callJson(name: string, args: unknown = {}): Promise<unknown> {
    const result = await this.call(name, args);
    const first = result.content[0];
    if (first?.type !== "text") {
      throw new Error(`tool "${name}" returned no text content`);
    }
    return JSON.parse(first.text) as unknown;
  }
}

/**
 * A pattern matching `text` as it appears in the error {@link CapturedTools.call} throws when a
 * tool's schema refuses its arguments.
 *
 * That error's message is Zod's list of issues as JSON, so a `"` inside an issue's message arrives
 * escaped as `\"`, and a pattern written against the refusal as a person reads it — `must not
 * start with "-"` — never matches. Written through this, it does, and nothing else does: the text
 * is matched literally, not as a pattern.
 */
export function refusalSaying(text: string): RegExp {
  const asInJson = JSON.stringify(text).slice(1, -1);
  return new RegExp(asInJson.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`));
}

/**
 * Every shape a connector's `register…Tools` takes.
 *
 * The third member is not redundant: a connector with consent-gated writes
 * declares `(server)` alone and builds its read registrar from it, which is
 * indistinguishable by arity from a read-only connector's `(reg)`. Both are
 * accepted here, and {@link captureTools} decides at runtime which it is.
 */
export type ConnectorRegistrar =
  | ((reg: ZodToolRegistrar) => void)
  | ((reg: ZodToolRegistrar, server: never) => void)
  | ((server: never) => void);

/** Did this failure come from handing the registrar where a server was wanted? */
export function isWrongArgumentShape(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return (
    err.message.includes("expected MCP server with .tool") ||
    // The registrar, handed where a server was wanted, called as one.
    err instanceof TypeError
  );
}

/** How the stand-in client answers a consent prompt. */
export interface ConsentAnswer {
  readonly action: "accept" | "decline" | "cancel";
  readonly content?: Record<string, unknown>;
}

/** Approval, with the form's own `confirm` answer the consent kit also requires. */
export const APPROVE: ConsentAnswer = { action: "accept", content: { confirm: true } };

/**
 * The client half of the server object the consent kit talks to: what the client advertised at
 * `initialize`, the hook the kit chains to learn when that happened, and the consent prompt.
 */
export interface ClientSurface {
  getClientCapabilities(): { elicitation?: unknown } | undefined;
  oninitialized?: (() => void) | undefined;
  elicitInput?: (params: { message: string }) => Promise<ConsentAnswer>;
}
