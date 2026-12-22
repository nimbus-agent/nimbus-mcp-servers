/** The registrars every Kubernetes tool module registers through, built once so they share one budget. */

import type { ConsentServer } from "../../../../shared/consent-kit.ts";
import {
  createPrepareToolRegistrar,
  createWriteToolRegistrar,
} from "../../../../shared/consent-kit.ts";
import {
  createRegisterSimpleTool,
  createZodToolRegistrar,
} from "../../../../shared/mcp-tool-kit.ts";

export function createKubernetesRegistrars(
  server: ConsentServer & { tool: (...args: never) => unknown },
) {
  const reg = createZodToolRegistrar(createRegisterSimpleTool(server));

  /**
   * Every MUTATING kubernetes tool goes through here. Outside the gateway this adds the
   * consent gate, the write-scope allow-list, the mutation budget and the audit record; inside
   * the gateway it is a pass-through, because executor.ts (I2) is the gate there.
   */
  const registerWriteTool = createWriteToolRegistrar(server, {
    connector: "kubernetes",
    scopeEnv: "NIMBUS_MCP_KUBERNETES_WRITE_SCOPE",
    scopeKinds: ["namespace"],
  });

  /**
   * Prepare tools (shared/prepare-tool-ids.ts) read the state a write is bound to, for the gateway
   * to call BEFORE the write's approval prompt; they are neither reads nor writes to the kit.
   */
  const registerPrepareTool = createPrepareToolRegistrar(server, {
    connector: "kubernetes",
    scopeEnv: "NIMBUS_MCP_KUBERNETES_WRITE_SCOPE",
    scopeKinds: ["namespace"],
  });

  return { reg, registerPrepareTool, registerWriteTool };
}

export type KubernetesRegistrars = ReturnType<typeof createKubernetesRegistrars>;
