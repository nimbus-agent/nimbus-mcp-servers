/** The two servers the kit registers on, and registration on the gateway one. */

import type { McpListResult, ZodObjectSchema } from "@nimbus-dev/sdk/connector-kit";

import type { LayerServer } from "../layer-server.ts";

/** The subset of a registered tool's handle this kit needs. */
export type ToolHandle = { disable(): void };

/**
 * The structural subset of the upstream `McpServer` the kit uses in GATEWAY mode.
 *
 * Narrowed deliberately so tests can supply a fake without a transport, and so the kit's real
 * dependencies are visible in one place. In gateway mode the kit registers the raw handler and
 * asks no one: the gateway's executor is the gate there.
 */
export type GatewayConsentServer = {
  /**
   * `inputSchema` is `unknown` on purpose. The real signature wants the SDK's
   * `ZodRawShapeCompat | AnySchema`, and the connector kit's `ZodObjectSchema["shape"]` is
   * `Record<string, unknown>` — neither is assignable to the other, so a concrete type here makes
   * a real `McpServer` fail to satisfy this interface. The value is passed straight through and
   * never inspected by this kit.
   */
  registerTool(
    name: string,
    config: { description?: string; inputSchema?: unknown },
    cb: (args: unknown) => Promise<McpListResult>,
  ): ToolHandle;
  sendLoggingMessage(params: { level: "info" | "warning"; data: unknown }): Promise<void>;
  /** The four-argument registration every read tool goes through (`createRegisterSimpleTool`). */
  tool: (...args: never) => unknown;
};

/**
 * What a connector hands the kit: the server `createConnectorServer` built. In gateway mode that
 * is the upstream `McpServer`; in standalone mode it is the layer server
 * (`shared/layer-server.ts`), through which a write tool asks the client for consent.
 */
export type ConsentServer = GatewayConsentServer | LayerServer;

export function isLayerServer(server: ConsentServer): server is LayerServer {
  return "layer" in server;
}

/**
 * What the upstream server of a GATEWAY-mode connector is constructed with:
 * `new McpServer(info, { capabilities: CONSENT_SERVER_CAPABILITIES })`. Only
 * `shared/connector-server.ts` constructs one.
 *
 * In gateway mode the kit tells the client about every record with `notifications/message`, and
 * the upstream SDK sends that only for a server that declared the MCP `logging` capability. It
 * must be declared at construction: that is the only moment the SDK installs its
 * `logging/setLevel` handler. A standalone connector declares nothing: it runs on the layer
 * server, which sends no notifications, and writes each record to stderr instead.
 */
export const CONSENT_SERVER_CAPABILITIES = { logging: {} };

export function parseWith<T>(schema: ZodObjectSchema<T>, args: unknown): T {
  const parsed = schema.safeParse(args);
  if (!parsed.success) {
    throw new Error(parsed.error.message);
  }
  return parsed.data;
}

/** Registers the raw handler on the upstream server (gateway mode). */
export function registerOnGateway<T>(
  server: GatewayConsentServer,
  name: string,
  description: string,
  schema: ZodObjectSchema<T>,
  handler: (args: T) => Promise<McpListResult>,
): void {
  server.registerTool(
    name,
    { description, inputSchema: schema.shape },
    async (args: unknown): Promise<McpListResult> => handler(parseWith(schema, args)),
  );
}

export function notBuiltByFactory(connector: string): Error {
  return new Error(
    `nimbus-connector ${connector}: a standalone connector must be built with ` +
      "createConnectorServer (shared/connector-server.ts)",
  );
}
