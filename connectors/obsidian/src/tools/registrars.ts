/** The registrars and discovered vaults every Obsidian tool module registers against. */

import type { ConsentServer } from "../../../../shared/consent-kit.ts";
import { createWriteToolRegistrar } from "../../../../shared/consent-kit.ts";
import {
  createRegisterSimpleTool,
  createZodToolRegistrar,
} from "../../../../shared/mcp-tool-kit.ts";
import { discoverVaultsAndProblems, loadVaultPaths } from "./vaults.ts";

export function createObsidianRegistrars(
  server: ConsentServer & { tool: (...args: never) => unknown },
) {
  const registerSimpleTool = createRegisterSimpleTool(server);

  const reg = createZodToolRegistrar(registerSimpleTool);

  /**
   * Every MUTATING obsidian tool goes through here. Outside the gateway this adds the
   * consent gate, the write-scope allow-list, the mutation budget and the audit record; inside
   * the gateway it is a pass-through, because executor.ts (I2) is the gate there.
   */
  const registerWriteTool = createWriteToolRegistrar(server, {
    connector: "obsidian",
    scopeEnv: "NIMBUS_MCP_OBSIDIAN_WRITE_SCOPE",
    scopeKinds: ["vault"],
  });

  const DISCOVERY = discoverVaultsAndProblems(loadVaultPaths());
  const VAULTS = DISCOVERY.vaults;

  return { VAULTS, DISCOVERY, reg, registerWriteTool };
}

export type ObsidianRegistrars = ReturnType<typeof createObsidianRegistrars>;
