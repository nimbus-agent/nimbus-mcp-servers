/** Readers for what a tool or a server answered. */

import type { McpListResult } from "../../shared/mcp-tool-kit.ts";

/** The JSON a tool's first content block holds. Throws when there is no block. */
export function payloadOf<T = Record<string, unknown>>(res: McpListResult): T {
  return JSON.parse((res.content[0] as { text: string }).text) as T;
}

/** {@link payloadOf}, reading a result with no content as `{}`. */
export function payloadOrEmpty(result: McpListResult): Record<string, unknown> {
  return JSON.parse(result.content[0]?.text ?? "{}") as Record<string, unknown>;
}

/** The JSON of a text result; anything that is not one is returned as it is. */
export function parseResult(result: unknown): unknown {
  if (
    typeof result === "object" &&
    result !== null &&
    "content" in result &&
    Array.isArray((result as { content: unknown[] }).content)
  ) {
    const first = (result as { content: { type: string; text: string }[] }).content[0];
    if (first?.type === "text") {
      return JSON.parse(first.text) as unknown;
    }
  }
  return result;
}

/** The text of every content block of a JSON-RPC `tools/call` reply, joined. */
export function replyText(reply: { result?: Record<string, unknown> }): string {
  return ((reply.result?.["content"] as Array<{ text?: string }> | undefined) ?? [])
    .map((c) => c.text ?? "")
    .join("");
}
