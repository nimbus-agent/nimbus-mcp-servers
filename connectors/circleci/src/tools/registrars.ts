/** The registrars every CircleCI tool module registers through, built once so they share one budget. */

import type { ConsentServer } from "../../../../shared/consent-kit.ts";
import { createWriteToolRegistrar } from "../../../../shared/consent-kit.ts";
import {
  createRegisterSimpleTool,
  createZodToolRegistrar,
} from "../../../../shared/mcp-tool-kit.ts";
import { makeRestToolRegistrar } from "../../../../shared/rest-tool-kit.ts";
import { circleciFetch } from "./api.ts";

export function createCircleciRegistrars(
  server: ConsentServer & { tool: (...args: never) => unknown },
) {
  const reg = createZodToolRegistrar(createRegisterSimpleTool(server));

  /**
   * Every MUTATING circleci tool goes through here. Outside the gateway this adds the
   * consent gate, the write-scope allow-list, the mutation budget and the audit record; inside
   * the gateway it is a pass-through, because executor.ts (I2) is the gate there.
   */
  const registerWriteTool = createWriteToolRegistrar(server, {
    connector: "circleci",
    scopeEnv: "NIMBUS_MCP_CIRCLECI_WRITE_SCOPE",
    scopeKinds: ["project"],
  });

  /** Standard CircleCI read tool: token → circleciFetch(buildPath) → mcpJsonResultIfOk("CircleCI"). */
  const registerCciTool = makeRestToolRegistrar({
    registrar: reg,
    tokenEnv: "CIRCLECI_API_TOKEN",
    serviceLabel: "CircleCI",
    fetch: circleciFetch,
  });

  return { reg, registerCciTool, registerWriteTool };
}

export type CircleciRegistrars = ReturnType<typeof createCircleciRegistrars>;
