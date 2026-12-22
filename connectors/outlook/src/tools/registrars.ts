/** The registrars and granted scopes every Outlook tool module registers against, built once so they share one budget. */

import { type ConsentServer, createWriteToolRegistrar } from "../../../../shared/consent-kit.ts";
import {
  createRegisterSimpleTool,
  createZodToolRegistrar,
} from "../../../../shared/mcp-tool-kit.ts";
import {
  makeRestToolRegistrar,
  makeRestWriteToolRegistrar,
} from "../../../../shared/rest-tool-kit.ts";
import { parseMicrosoftOAuthScopesFromEnv } from "../tool-scope-policy.ts";
import { graphRequest } from "./graph.ts";

export function createOutlookRegistrars(
  server: ConsentServer & { tool: (...args: never) => unknown },
) {
  const reg = createZodToolRegistrar(createRegisterSimpleTool(server));

  const grantedOutlookScopes = parseMicrosoftOAuthScopesFromEnv();

  /**
   * Every MUTATING outlook tool goes through here. Outside the gateway this adds the
   * consent gate, the write-scope allow-list, the mutation budget and the audit record; inside
   * the gateway it is a pass-through, because executor.ts (I2) is the gate there.
   */
  const registerWriteTool = createWriteToolRegistrar(server, {
    connector: "outlook",
    scopeEnv: "NIMBUS_MCP_OUTLOOK_WRITE_SCOPE",
    scopeKinds: ["recipient", "calendar"],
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

  /** The write-tool equivalent of `registerOutlookTool`, routed through the write registrar. */
  const registerOutlookWriteTool = makeRestWriteToolRegistrar({ registerWriteTool, ...graphRest });

  const registerOutlookTool = makeRestToolRegistrar({ registrar: reg, ...graphRest });

  return { grantedOutlookScopes, registerOutlookTool, registerOutlookWriteTool, registerWriteTool };
}

export type OutlookRegistrars = ReturnType<typeof createOutlookRegistrars>;
