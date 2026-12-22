/** The registrars every Gmail tool module registers through, built once so they share one budget. */

import { type ConsentServer, createWriteToolRegistrar } from "../../../../shared/consent-kit.ts";
import {
  createRegisterSimpleTool,
  createZodToolRegistrar,
} from "../../../../shared/mcp-tool-kit.ts";
import {
  makeRestToolRegistrar,
  makeRestWriteToolRegistrar,
} from "../../../../shared/rest-tool-kit.ts";
import { gmailFetch } from "./api.ts";

export function createGmailRegistrars(
  server: ConsentServer & { tool: (...args: never) => unknown },
) {
  const reg = createZodToolRegistrar(createRegisterSimpleTool(server));

  /**
   * Every MUTATING gmail tool goes through here. Outside the gateway this adds the
   * consent gate, the write-scope allow-list, the mutation budget and the audit record; inside
   * the gateway it is a pass-through, because executor.ts (I2) is the gate there.
   */
  const registerWriteTool = createWriteToolRegistrar(server, {
    connector: "gmail",
    scopeEnv: "NIMBUS_MCP_GMAIL_WRITE_SCOPE",
    scopeKinds: ["recipient", "draft", "thread"],
  });

  /**
   * Standard Gmail tool, read or write: token → gmailFetch(buildPath[, buildInit]) →
   * mcpJsonResultIfOk("Gmail API", …, 200).
   */
  const gmailRest = {
    tokenEnv: "GOOGLE_OAUTH_ACCESS_TOKEN",
    serviceLabel: "Gmail API",
    fetch: gmailFetch,
    snippetMax: 200,
  } as const;

  const registerGmailTool = makeRestToolRegistrar({ registrar: reg, ...gmailRest });

  /** The write-tool equivalent of `registerGmailTool`, routed through the write registrar. */
  const registerGmailWriteTool = makeRestWriteToolRegistrar({ registerWriteTool, ...gmailRest });

  return { registerGmailTool, registerGmailWriteTool };
}

export type GmailRegistrars = ReturnType<typeof createGmailRegistrars>;
