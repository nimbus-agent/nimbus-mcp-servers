/** The registrars every Linear tool module registers through, built once so they share one budget. */

import type { ConsentServer } from "../../../../shared/consent-kit.ts";
import { createWriteToolRegistrar } from "../../../../shared/consent-kit.ts";
import {
  createRegisterSimpleTool,
  createZodToolRegistrar,
} from "../../../../shared/mcp-tool-kit.ts";

export function createLinearRegistrars(
  server: ConsentServer & { tool: (...args: never) => unknown },
) {
  const registerSimpleTool = createRegisterSimpleTool(server);

  const reg = createZodToolRegistrar(registerSimpleTool);

  /**
   * Every MUTATING linear tool goes through here. Outside the gateway this adds the
   * consent gate, the write-scope allow-list, the mutation budget and the audit record; inside
   * the gateway it is a pass-through, because executor.ts (I2) is the gate there.
   */
  const registerWriteTool = createWriteToolRegistrar(server, {
    connector: "linear",
    scopeEnv: "NIMBUS_MCP_LINEAR_WRITE_SCOPE",
    scopeKinds: ["team", "issue"],
  });

  return { reg, registerWriteTool };
}

export type LinearRegistrars = ReturnType<typeof createLinearRegistrars>;
