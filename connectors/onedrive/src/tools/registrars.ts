/** The registrars every OneDrive tool module registers through, built once so they share one budget. */

import { type ConsentServer, createWriteToolRegistrar } from "../../../../shared/consent-kit.ts";
import {
  createRegisterSimpleTool,
  createZodToolRegistrar,
} from "../../../../shared/mcp-tool-kit.ts";
import {
  makeRestToolRegistrar,
  makeRestWriteToolRegistrar,
} from "../../../../shared/rest-tool-kit.ts";
import { graphRequest } from "./graph.ts";

export function createOnedriveRegistrars(
  server: ConsentServer & { tool: (...args: never) => unknown },
) {
  const reg = createZodToolRegistrar(createRegisterSimpleTool(server));

  /**
   * Every MUTATING onedrive tool goes through here. Outside the gateway this adds the
   * consent gate, the write-scope allow-list, the mutation budget and the audit record; inside
   * the gateway it is a pass-through, because executor.ts (I2) is the gate there.
   */
  const registerWriteTool = createWriteToolRegistrar(server, {
    connector: "onedrive",
    scopeEnv: "NIMBUS_MCP_ONEDRIVE_WRITE_SCOPE",
    scopeKinds: ["item"],
  });

  /**
   * Standard Graph tool, read or write: token → graphRequest(buildPath[, buildInit]) →
   * mcpJsonResultIfOk("Graph", …, 200).
   */
  const graphRest = {
    tokenEnv: "MICROSOFT_OAUTH_ACCESS_TOKEN",
    serviceLabel: "Graph",
    fetch: graphRequest,
    snippetMax: 200,
  } as const;

  /** The write-tool equivalent of `registerOnedriveTool`, routed through the write registrar. */
  const registerOnedriveWriteTool = makeRestWriteToolRegistrar({ registerWriteTool, ...graphRest });

  const registerOnedriveTool = makeRestToolRegistrar({ registrar: reg, ...graphRest });

  return { reg, registerOnedriveTool, registerOnedriveWriteTool, registerWriteTool };
}

export type OnedriveRegistrars = ReturnType<typeof createOnedriveRegistrars>;
