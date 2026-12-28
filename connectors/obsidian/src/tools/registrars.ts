/** The registrars and discovered vaults every Obsidian tool module registers against. */

import type { ConsentServer } from "../../../../shared/consent-kit.ts";
import { createWriteToolRegistrar } from "../../../../shared/consent-kit.ts";
import { messageOf } from "../../../../shared/error-text.ts";
import {
  createRegisterSimpleTool,
  createZodToolRegistrar,
  type McpListResult,
} from "../../../../shared/mcp-tool-kit.ts";
import { discoverVaultsAndProblems, loadVaultPaths, withoutVaultRoots } from "./vaults.ts";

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

  /**
   * A tool body as the handler the registrars take. Every obsidian tool works the vault with
   * synchronous file calls, so its body is synchronous; what it throws rejects the call, and says
   * nothing of where a vault is on this computer.
   */
  function vaultTool<T>(body: (parsed: T) => McpListResult): (parsed: T) => Promise<McpListResult> {
    return (parsed) =>
      Promise.resolve()
        .then(() => body(parsed))
        .catch((e: unknown) => {
          throw new Error(withoutVaultRoots(messageOf(e), VAULTS));
        });
  }

  return { VAULTS, DISCOVERY, reg, registerWriteTool, vaultTool };
}

export type ObsidianRegistrars = ReturnType<typeof createObsidianRegistrars>;
