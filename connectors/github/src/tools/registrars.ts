/** The registrars every GitHub tool module registers through, built once so they share one budget. */

import {
  type ConsentServer,
  createPrepareToolRegistrar,
  createWriteToolRegistrar,
  type WriteToolConfig,
} from "../../../../shared/consent-kit.ts";
import { ghFetch } from "../../../../shared/github-rest.ts";
import {
  createRegisterSimpleTool,
  createZodToolRegistrar,
  type ZodObjectSchema,
} from "../../../../shared/mcp-tool-kit.ts";
import {
  makeRestToolRegistrar,
  makeRestWriteToolRegistrar,
} from "../../../../shared/rest-tool-kit.ts";

export function createGithubRegistrars(
  server: ConsentServer & { tool: (...args: never) => unknown },
) {
  const registerSimpleTool = createRegisterSimpleTool(server);

  const reg = createZodToolRegistrar(registerSimpleTool);

  /**
   * Every MUTATING GitHub tool goes through here. Outside the gateway this adds the consent gate,
   * the write-scope allow-list, the mutation budget and the audit record; inside the gateway it is a
   * pass-through, because executor.ts (I2) is the gate there.
   */
  const registerWriteTool = createWriteToolRegistrar(server, {
    connector: "github",
    scopeEnv: "NIMBUS_MCP_GITHUB_WRITE_SCOPE",
    scopeKinds: ["repo"],
  });

  /**
   * Prepare tools (shared/prepare-tool-ids.ts) read the state a write is bound to, for the gateway to
   * call BEFORE the write's approval prompt; they are neither reads nor writes to the kit.
   */
  const registerPrepareTool = createPrepareToolRegistrar(server, {
    connector: "github",
    scopeEnv: "NIMBUS_MCP_GITHUB_WRITE_SCOPE",
    scopeKinds: ["repo"],
  });

  /** Standard GitHub tool, read or write: token → ghFetch(buildPath[, buildInit]) → mcpJsonResultIfOk("GitHub"). */
  const githubRest = { tokenEnv: "GITHUB_PAT", serviceLabel: "GitHub", fetch: ghFetch } as const;

  const registerGithubTool = makeRestToolRegistrar({ registrar: reg, ...githubRest });

  const registerRestWriteTool = makeRestWriteToolRegistrar({ registerWriteTool, ...githubRest });

  const repoScope = (p: { owner: string; repo: string }): { kind: string; value: string } => ({
    kind: "repo",
    value: `${p.owner}/${p.repo}`,
  });

  /**
   * The write-tool equivalent of `registerGithubTool`, routed through the write registrar.
   * `scopeTargetOf` is supplied here rather than per tool — every GitHub mutation is scoped to one
   * `owner/repo`, and deriving it centrally means a new write tool cannot forget it.
   */
  function registerGithubWriteTool<T extends { owner: string; repo: string }>(
    name: string,
    cfg: Omit<WriteToolConfig<T>, "scopeTargetOf">,
    description: string,
    schema: ZodObjectSchema<T>,
    buildPath: (parsed: T) => string,
    buildInit?: (parsed: T) => RequestInit,
  ): void {
    registerRestWriteTool(
      name,
      { ...cfg, scopeTargetOf: repoScope },
      description,
      schema,
      buildPath,
      buildInit,
    );
  }

  return {
    reg,
    registerGithubTool,
    registerGithubWriteTool,
    registerPrepareTool,
    registerWriteTool,
    repoScope,
  };
}

export type GithubRegistrars = ReturnType<typeof createGithubRegistrars>;
