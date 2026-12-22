/** The registrars every GitLab tool module registers through, built once so they share one budget. */

import {
  type ConsentServer,
  createPrepareToolRegistrar,
  createWriteToolRegistrar,
  type WriteToolConfig,
} from "../../../../shared/consent-kit.ts";
import {
  createRegisterSimpleTool,
  createZodToolRegistrar,
  type ZodObjectSchema,
} from "../../../../shared/mcp-tool-kit.ts";
import {
  makeRestToolRegistrar,
  makeRestWriteToolRegistrar,
} from "../../../../shared/rest-tool-kit.ts";
import { glFetch } from "./rest.ts";

export function createGitlabRegistrars(
  server: ConsentServer & { tool: (...args: never) => unknown },
) {
  const registerSimpleTool = createRegisterSimpleTool(server);

  const reg = createZodToolRegistrar(registerSimpleTool);

  /**
   * Every MUTATING gitlab tool goes through here. Outside the gateway this adds the
   * consent gate, the write-scope allow-list, the mutation budget and the audit record; inside
   * the gateway it is a pass-through, because executor.ts (I2) is the gate there.
   */
  const registerWriteTool = createWriteToolRegistrar(server, {
    connector: "gitlab",
    scopeEnv: "NIMBUS_MCP_GITLAB_WRITE_SCOPE",
    scopeKinds: ["repo"],
  });

  /**
   * Prepare tools (shared/prepare-tool-ids.ts) read the state a write is bound to, for the gateway to
   * call BEFORE the write's approval prompt; they are neither reads nor writes to the kit.
   */
  const registerPrepareTool = createPrepareToolRegistrar(server, {
    connector: "gitlab",
    scopeEnv: "NIMBUS_MCP_GITLAB_WRITE_SCOPE",
    scopeKinds: ["repo"],
  });

  /**
   * Standard GitLab tool, read or write: `token → glFetch(buildUrl[, buildInit]) →
   * mcpJsonResultIfOk("GitLab", res)`. `buildUrl` returns the relative path (or absolute URL) and
   * `buildInit` the optional fetch init (method/body). Tools with a non-standard tail (raw text
   * trace, custom error text) stay hand-written below.
   */
  const gitlabRest = { tokenEnv: "GITLAB_PAT", serviceLabel: "GitLab", fetch: glFetch } as const;

  const registerGitlabTool = makeRestToolRegistrar({ registrar: reg, ...gitlabRest });

  const registerRestWriteTool = makeRestWriteToolRegistrar({ registerWriteTool, ...gitlabRest });

  /**
   * The write-tool equivalent of `registerGitlabTool`, routed through the write registrar.
   * `scopeTargetOf` is supplied here rather than per tool — every GitLab mutation is scoped to one
   * project — so a new write tool cannot forget it.
   */
  function registerGitlabWriteTool<T extends { projectPath: string }>(
    name: string,
    cfg: Omit<WriteToolConfig<T>, "scopeTargetOf">,
    description: string,
    schema: ZodObjectSchema<T>,
    buildUrl: (p: T) => string,
    buildInit?: (p: T) => RequestInit,
  ): void {
    registerRestWriteTool(
      name,
      { ...cfg, scopeTargetOf: (p) => ({ kind: "repo", value: p.projectPath }) },
      description,
      schema,
      buildUrl,
      buildInit,
    );
  }

  return {
    reg,
    registerGitlabTool,
    registerGitlabWriteTool,
    registerPrepareTool,
    registerWriteTool,
  };
}

export type GitlabRegistrars = ReturnType<typeof createGitlabRegistrars>;
