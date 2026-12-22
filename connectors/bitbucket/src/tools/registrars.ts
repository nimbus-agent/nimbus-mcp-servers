/** The registrars every Bitbucket tool module registers through, built once so they share one budget. */

import { z } from "zod";
import type { ConsentServer } from "../../../../shared/consent-kit.ts";
import { createWriteToolRegistrar } from "../../../../shared/consent-kit.ts";
import {
  createRegisterSimpleTool,
  createZodToolRegistrar,
} from "../../../../shared/mcp-tool-kit.ts";

export function createBitbucketRegistrars(
  server: ConsentServer & { tool: (...args: never) => unknown },
) {
  const registerSimpleTool = createRegisterSimpleTool(server);

  const reg = createZodToolRegistrar(registerSimpleTool);

  /**
   * Every MUTATING bitbucket tool goes through here. Outside the gateway this adds the
   * consent gate, the write-scope allow-list, the mutation budget and the audit record; inside
   * the gateway it is a pass-through, because executor.ts (I2) is the gate there.
   */
  const registerWriteTool = createWriteToolRegistrar(server, {
    connector: "bitbucket",
    scopeEnv: "NIMBUS_MCP_BITBUCKET_WRITE_SCOPE",
    scopeKinds: ["repo"],
  });

  const repoFullArg = z.object({
    repoFull: z
      .string()
      .min(3)
      .describe("Repository full name: workspace/repo_slug (e.g. myteam/my-service)"),
  });

  return { reg, registerWriteTool, repoFullArg };
}

export type BitbucketRegistrars = ReturnType<typeof createBitbucketRegistrars>;
