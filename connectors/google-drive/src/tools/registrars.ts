/** The registrars every Google Drive tool module registers through, built once so they share one budget. */

import {
  type ConsentServer,
  createWriteToolRegistrar,
  type WriteToolConfig,
} from "../../../../shared/consent-kit.ts";
import {
  createRegisterSimpleTool,
  createZodToolRegistrar,
  mcpJsonResult,
  requireProcessEnv,
  type ZodObjectSchema,
} from "../../../../shared/mcp-tool-kit.ts";

export function createGoogleDriveRegistrars(
  server: ConsentServer & { tool: (...args: never) => unknown },
) {
  const reg = createZodToolRegistrar(createRegisterSimpleTool(server));

  /**
   * Register a Drive tool whose body is the repeated shape `parse → token →
   * data = await drive<X>(token, …) → mcpJsonResult(data)`. The parse + the
   * `throw new Error(parsed.error.message)` live once in the shared registrar; the
   * handler receives the validated args + the OAuth token and returns the value to
   * wrap. Handlers needing a pre-wrap check (e.g. download's `!result.ok` throw)
   * do it inside the handler and return the payload.
   */

  /**
   * Every MUTATING google-drive tool goes through here. Outside the gateway this adds the
   * consent gate, the write-scope allow-list, the mutation budget and the audit record; inside
   * the gateway it is a pass-through, because executor.ts (I2) is the gate there.
   */
  const registerWriteTool = createWriteToolRegistrar(server, {
    connector: "google-drive",
    scopeEnv: "NIMBUS_MCP_GOOGLE_DRIVE_WRITE_SCOPE",
    scopeKinds: ["folder", "file"],
  });

  /**
   * The write-tool equivalent of `registerDriveTool`: identical token handling and result wrapping,
   * routed through the write registrar.
   */
  function registerDriveWriteTool<T>(
    name: string,
    cfg: WriteToolConfig<T>,
    description: string,
    schema: ZodObjectSchema<T>,
    handler: (args: T, token: string) => Promise<unknown>,
  ): void {
    registerWriteTool(name, cfg, description, schema, async (parsed) => {
      const token = requireProcessEnv("GOOGLE_OAUTH_ACCESS_TOKEN");
      return mcpJsonResult(await handler(parsed, token));
    });
  }

  function registerDriveTool<T>(
    name: string,
    description: string,
    schema: ZodObjectSchema<T>,
    handler: (args: T, token: string) => Promise<unknown>,
  ): void {
    reg(name, description, schema, async (parsed) => {
      const token = requireProcessEnv("GOOGLE_OAUTH_ACCESS_TOKEN");
      return mcpJsonResult(await handler(parsed, token));
    });
  }

  return { registerDriveTool, registerDriveWriteTool };
}

export type GoogleDriveRegistrars = ReturnType<typeof createGoogleDriveRegistrars>;
