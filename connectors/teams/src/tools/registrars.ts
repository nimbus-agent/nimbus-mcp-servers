/** The registrars every Teams tool module registers through, built once so they share one budget. */

import type { ConsentServer } from "../../../../shared/consent-kit.ts";
import { createWriteToolRegistrar } from "../../../../shared/consent-kit.ts";
import {
  createRegisterSimpleTool,
  createZodToolRegistrar,
} from "../../../../shared/mcp-tool-kit.ts";

export function createTeamsRegistrars(
  server: ConsentServer & { tool: (...args: never) => unknown },
) {
  const registerSimpleTool = createRegisterSimpleTool(server);

  const reg = createZodToolRegistrar(registerSimpleTool);

  /**
   * Every MUTATING teams tool goes through here. Outside the gateway this adds the
   * consent gate, the write-scope allow-list, the mutation budget and the audit record; inside
   * the gateway it is a pass-through, because executor.ts (I2) is the gate there.
   */
  const registerWriteTool = createWriteToolRegistrar(server, {
    connector: "teams",
    scopeEnv: "NIMBUS_MCP_TEAMS_WRITE_SCOPE",
    scopeKinds: ["channel", "chat"],
  });

  return { reg, registerWriteTool };
}

export type TeamsRegistrars = ReturnType<typeof createTeamsRegistrars>;
