/** The registrars every GitHub Actions tool module registers through, built once so they share one budget. */

import type { ConsentServer } from "../../../../shared/consent-kit.ts";
import { createWriteToolRegistrar } from "../../../../shared/consent-kit.ts";
import { ghFetch } from "../../../../shared/github-rest.ts";
import {
  createRegisterSimpleTool,
  createZodToolRegistrar,
} from "../../../../shared/mcp-tool-kit.ts";
import { makeRestToolRegistrar } from "../../../../shared/rest-tool-kit.ts";

export function createGithubActionsRegistrars(
  server: ConsentServer & { tool: (...args: never) => unknown },
) {
  const reg = createZodToolRegistrar(createRegisterSimpleTool(server));

  /**
   * Every MUTATING github-actions tool goes through here. Outside the gateway this adds the
   * consent gate, the write-scope allow-list, the mutation budget and the audit record; inside
   * the gateway it is a pass-through, because executor.ts (I2) is the gate there.
   */
  const registerWriteTool = createWriteToolRegistrar(server, {
    connector: "github-actions",
    scopeEnv: "NIMBUS_MCP_GITHUB_ACTIONS_WRITE_SCOPE",
    scopeKinds: ["repo"],
  });

  /** Standard GitHub Actions tool: token → ghFetch(buildPath) → mcpJsonResultIfOk("GitHub Actions"). */
  const registerGhaTool = makeRestToolRegistrar({
    registrar: reg,
    tokenEnv: "GITHUB_PAT",
    serviceLabel: "GitHub Actions",
    fetch: ghFetch,
  });

  return { reg, registerGhaTool, registerWriteTool };
}

export type GithubActionsRegistrars = ReturnType<typeof createGithubActionsRegistrars>;
