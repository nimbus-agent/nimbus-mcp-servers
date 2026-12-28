/** Stand-ins for the MCP server, for a test that keeps its own map of the registered handlers. */

import type { McpListResult } from "../../shared/mcp-tool-kit.ts";

/** A captured tool handler, called with the arguments as they are: no schema check. */
export type ToolHandler = (args: unknown) => Promise<McpListResult>;

/**
 * Minimal server for the consent kit. In gateway mode it never reads the capability surface, but
 * it DOES register through `registerTool` — so this records into the same sink the read registrar
 * fills, or the connector's write tools would vanish from the captured surface.
 */
export function consentFakeServer(sink: (name: string, handler: unknown) => void): never {
  return {
    server: { getClientCapabilities: () => undefined },
    registerTool: (name: string, _cfg: unknown, handler: unknown) => {
      sink(name, handler);
      return { disable: () => undefined };
    },
    sendToolListChanged: () => undefined,
    sendLoggingMessage: () => Promise.resolve(),
  } as unknown as never;
}

/** A server that records what either registration call gives it. */
export function recordingServer() {
  const handlers = new Map<string, ToolHandler>();
  const server = {
    tool: (name: string, _desc: string, _shape: unknown, handler: ToolHandler): void => {
      handlers.set(name, handler);
    },

    // The consent kit registers through `registerTool`, which returns a handle; the deprecated
    // `tool` above is what the read tools still use. Both record into the same map.
    registerTool: (name: string, _cfg: unknown, handler: ToolHandler): { disable: () => void } => {
      handlers.set(name, handler);
      return { disable: () => undefined };
    },
  };
  return { server, handlers };
}

/** The captured handler of `name`; throws for a tool that was never registered. */
export function handlerFor(tools: Map<string, ToolHandler>, name: string): ToolHandler {
  const handler = tools.get(name);
  if (handler === undefined) throw new Error(`tool not registered: ${name}`);
  return handler;
}
