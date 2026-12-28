/** What the Snowflake server tests share: the registered tools, keyed by name. */

import { consentFakeServer, type ToolHandler } from "../../../scripts/connector-tool-harness.ts";
import type { McpListResult, ZodObjectSchema } from "../../../shared/mcp-tool-kit.ts";
import { registerSnowflakeTools } from "../src/server.ts";

/** Capture the registered tool handlers without starting a real stdio transport. */
export function captureTools(): Map<string, ToolHandler> {
  const tools = new Map<string, ToolHandler>();
  registerSnowflakeTools(
    <T>(n: string, _d: string, _s: ZodObjectSchema<T>, h: (a: T) => Promise<McpListResult>) =>
      tools.set(n, h as ToolHandler),
    consentFakeServer((n, h) => tools.set(n, h as ToolHandler)),
  );
  return tools;
}

/** A SQL API `/api/v2/statements` reply listing tables: `rowType` names the columns of `data`. */
export function statementsResponse(rows: string[][]): string {
  return JSON.stringify({
    resultSetMetaData: {
      rowType: [
        { name: "DATABASE_NAME" },
        { name: "SCHEMA_NAME" },
        { name: "TABLE_NAME" },
        { name: "ROW_COUNT" },
        { name: "LAST_ALTERED" },
      ],
    },
    data: rows,
  });
}
