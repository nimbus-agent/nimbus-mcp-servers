/** What the Tableau server tests share: the registered tools, keyed by name. */

import { consentFakeServer, type ToolHandler } from "../../../scripts/connector-tool-harness.ts";
import type { McpListResult, ZodObjectSchema } from "../../../shared/mcp-tool-kit.ts";
import { registerTableauTools } from "../src/server.ts";

/** Capture the registered tool handlers without starting a real stdio transport. */
export function captureTools(): Map<string, ToolHandler> {
  const tools = new Map<string, ToolHandler>();
  registerTableauTools(
    <T>(n: string, _d: string, _s: ZodObjectSchema<T>, h: (a: T) => Promise<McpListResult>) =>
      tools.set(n, h as ToolHandler),
    consentFakeServer((n, h) => tools.set(n, h as ToolHandler)),
  );
  return tools;
}
