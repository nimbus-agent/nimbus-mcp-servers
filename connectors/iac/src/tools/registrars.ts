/** The registrars and scope targets every IaC tool module registers with, built once so they share one budget. */

import type { ConsentServer } from "../../../../shared/consent-kit.ts";
import {
  createPrepareToolRegistrar,
  createWriteToolRegistrar,
} from "../../../../shared/consent-kit.ts";
import {
  createRegisterSimpleTool,
  createZodToolRegistrar,
} from "../../../../shared/mcp-tool-kit.ts";

export function createIacRegistrars(server: ConsentServer & { tool: (...args: never) => unknown }) {
  const reg = createZodToolRegistrar(createRegisterSimpleTool(server));

  const cfg = {
    connector: "iac",
    scopeEnv: "NIMBUS_MCP_IAC_WRITE_SCOPE",
    scopeKinds: ["dir", "stack"],
  } as const;

  /**
   * Every MUTATING iac tool goes through here. Outside the gateway this adds the
   * consent gate, the write-scope allow-list, the mutation budget and the audit record; inside
   * the gateway it is a pass-through, because executor.ts (I2) is the gate there.
   */
  const registerWriteTool = createWriteToolRegistrar(server, cfg);

  /** Tools the gateway calls before a write's prompt: they change nothing but a scratch area. */
  const registerPrepareTool = createPrepareToolRegistrar(server, cfg);

  const dirScope = (p: { workingDirectory: string }): { kind: string; value: string } => ({
    kind: "dir",
    value: p.workingDirectory,
  });

  const stackScope = (p: { stackName: string }): { kind: string; value: string } => ({
    kind: "stack",
    value: p.stackName,
  });

  return { dirScope, reg, registerPrepareTool, registerWriteTool, stackScope };
}

export type IacRegistrars = ReturnType<typeof createIacRegistrars>;
