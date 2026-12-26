import { type ConsentServer, createWriteToolRegistrar } from "../../../shared/consent-kit.ts";
import { createRegisterSimpleTool, createZodToolRegistrar } from "../../../shared/mcp-tool-kit.ts";
import { registerReadTools } from "./tools/reads.ts";
import { registerWriteTools } from "./tools/writes.ts";

/** Tool names exposed by this connector, for contract and introspection tests. */
export const MONDAY_TOOL_NAMES = [
  "monday_board_list",
  "monday_board_get",
  "monday_item_list",
  "monday_item_get",
  "monday_user_search",
  "monday_item_create",
  "monday_comment_add",
  "monday_item_update",
  "monday_item_status_set",
  "monday_item_assign",
] as const;

export function registerMondayTools(
  server: ConsentServer & { tool: (...args: never) => unknown },
): void {
  registerReadTools(createZodToolRegistrar(createRegisterSimpleTool(server)));
  const registerWriteTool = createWriteToolRegistrar(server, {
    connector: "monday",
    scopeEnv: "NIMBUS_MCP_MONDAY_WRITE_SCOPE",
    scopeKinds: ["board", "item"],
  });
  registerWriteTools({ registerWriteTool });
}
