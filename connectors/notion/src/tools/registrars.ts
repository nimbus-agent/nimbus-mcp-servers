/** The registrars every Notion tool module registers through, built once so they share one budget. */

import { type ConsentServer, createWriteToolRegistrar } from "../../../../shared/consent-kit.ts";
import {
  createRegisterSimpleTool,
  createZodToolRegistrar,
} from "../../../../shared/mcp-tool-kit.ts";

export function createNotionRegistrars(
  server: ConsentServer & { tool: (...args: never) => unknown },
) {
  const registerSimpleTool = createRegisterSimpleTool(server);

  const reg = createZodToolRegistrar(registerSimpleTool);

  /**
   * Every MUTATING notion tool goes through here. Outside the gateway this adds the
   * consent gate, the write-scope allow-list, the mutation budget and the audit record; inside
   * the gateway it is a pass-through, because executor.ts (I2) is the gate there.
   */
  const registerWriteTool = createWriteToolRegistrar(server, {
    connector: "notion",
    scopeEnv: "NIMBUS_MCP_NOTION_WRITE_SCOPE",
    scopeKinds: ["page", "database", "block"],
  });

  return { reg, registerWriteTool };
}

export type NotionRegistrars = ReturnType<typeof createNotionRegistrars>;
