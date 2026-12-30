import { type ConsentServer, createWriteToolRegistrar } from "../../../shared/consent-kit.ts";
import { createRegisterSimpleTool, createZodToolRegistrar } from "../../../shared/mcp-tool-kit.ts";
import { registerReadTools } from "./tools/reads.ts";
import { registerWriteTools } from "./tools/writes.ts";

/** Tool names exposed by this connector, for contract and introspection tests. */
export const AZURE_DEVOPS_TOOL_NAMES = [
  "azure_devops_ticket_get",
  "azure_devops_ticket_type_list",
  "azure_devops_ticket_create",
  "azure_devops_ticket_comment_add",
  "azure_devops_ticket_update",
  "azure_devops_ticket_state_set",
  "azure_devops_ticket_assign",
] as const;

export function registerAzureDevopsTools(
  server: ConsentServer & { tool: (...args: never) => unknown },
): void {
  registerReadTools(createZodToolRegistrar(createRegisterSimpleTool(server)));
  const registerWriteTool = createWriteToolRegistrar(server, {
    connector: "azure-devops",
    scopeEnv: "NIMBUS_MCP_AZURE_DEVOPS_WRITE_SCOPE",
    scopeKinds: ["project", "ticket"],
  });
  registerWriteTools({ registerWriteTool });
}
