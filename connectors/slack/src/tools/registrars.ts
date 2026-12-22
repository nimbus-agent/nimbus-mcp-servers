/** The registrars every Slack tool module registers through, built once so they share one budget. */

import type { ConsentServer } from "../../../../shared/consent-kit.ts";
import { createWriteToolRegistrar } from "../../../../shared/consent-kit.ts";
import {
  createRegisterSimpleTool,
  createZodToolRegistrar,
} from "../../../../shared/mcp-tool-kit.ts";

export function createSlackRegistrars(
  server: ConsentServer & { tool: (...args: never) => unknown },
) {
  const registerSimpleTool = createRegisterSimpleTool(server);

  const reg = createZodToolRegistrar(registerSimpleTool);

  /**
   * Every MUTATING slack tool goes through here. Outside the gateway this adds the
   * consent gate, the write-scope allow-list, the mutation budget and the audit record; inside
   * the gateway it is a pass-through, because executor.ts (I2) is the gate there.
   */
  const registerWriteTool = createWriteToolRegistrar(server, {
    connector: "slack",
    scopeEnv: "NIMBUS_MCP_SLACK_WRITE_SCOPE",
    // `user` scopes a direct message by the recipient's user id, which is all a DM has before
    // `conversations.open` creates its channel.
    scopeKinds: ["channel", "user", "view"],
  });

  return { reg, registerWriteTool };
}

export type SlackRegistrars = ReturnType<typeof createSlackRegistrars>;
