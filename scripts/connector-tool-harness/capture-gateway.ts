/** Capture a connector's tools as the gateway sees them: recording registrars, no server. */

import { z } from "zod";
import type { McpListResult } from "../../shared/mcp-tool-kit.ts";
import type { ZodToolRegistrar } from "../../shared/run-read-only-mcp-connector.ts";
import {
  CapturedTools,
  type ClientSurface,
  type ConnectorRegistrar,
  isWrongArgumentShape,
} from "./captured-tools.ts";

/** The recording pair a capture attempt drives a connector's registrar with. */
interface Recorders {
  readonly reg: ZodToolRegistrar;
  readonly server: never;
}

/**
 * The client a capture stands in with when the caller supplies none. In gateway mode the consent
 * kit never reads the capability surface, so it exists to complete the shape, not because it is
 * exercised. A new one per capture: a standalone-mode kit chains its handshake hook onto the client
 * it is given, and a shared default would carry one capture's hook into the next.
 */
function silentClient(): ClientSurface {
  return { getClientCapabilities: (): undefined => undefined };
}

function makeRecorders(captured: CapturedTools, client: ClientSurface = silentClient()): Recorders {
  const handle = { disable: (): undefined => undefined };
  const reg = ((
    name: string,
    description: string,
    schema: unknown,
    handler: (args: unknown) => Promise<McpListResult>,
  ): void => {
    captured.add({ name, description, schema, handler });
  }) as unknown as ZodToolRegistrar;

  const server = {
    server: client,
    // `createRegisterSimpleTool` binds `.tool` and passes a raw Zod SHAPE where
    // the Zod registrar passes a built schema. Rebuilding the object here means
    // a caller sees one schema type whichever path a tool was registered by.
    tool: (
      name: string,
      description: string,
      shape: Record<string, unknown>,
      handler: (args: unknown) => Promise<McpListResult>,
    ) => {
      captured.add({ name, description, schema: z.object(shape as z.ZodRawShape), handler });
      return handle;
    },
    registerTool: (
      name: string,
      config: { description?: string; inputSchema?: unknown },
      handler: (args: unknown) => Promise<McpListResult>,
    ) => {
      captured.add({
        name,
        description: config.description ?? "",
        schema: z.object((config.inputSchema ?? {}) as z.ZodRawShape),
        handler,
      });
      return handle;
    },
    sendToolListChanged: (): undefined => undefined,
    sendLoggingMessage: (): Promise<void> => Promise.resolve(),
  } as unknown as never;

  return { reg, server };
}

/**
 * Run a connector's `register…Tools` function against recording stand-ins and
 * return everything it registered.
 *
 * Connectors take one of two first arguments — the Zod registrar (`reg`) for
 * the read-only ones, or the MCP server for the ones that also register
 * consent-gated writes — and a one-parameter signature does not say which. The
 * two are not interchangeable and cannot be merged into a single probe: the
 * registrar must be callable and `createRegisterSimpleTool` requires
 * `typeof server === "object"`, so one value cannot be both.
 *
 * So both orders are tried, registrar first. A wrong guess registers nothing or
 * throws, and the right one is kept; if neither works the original failure is
 * rethrown rather than reported as an empty surface, because a connector that
 * silently registers no tools is exactly the bug this is here to catch.
 *
 * Three registration paths are recorded — `reg(...)`, `server.tool(...)` and
 * `server.registerTool(...)` — into one container, so a mutating connector's
 * read AND write tools land in the same captured surface.
 */
export function captureTools(register: ConnectorRegistrar): CapturedTools {
  return captureWith(register, (captured) => ({
    recorders: makeRecorders(captured),
    settle: (): undefined => undefined,
  }));
}

/**
 * {@link captureTools}' probe, over recorders the caller builds. `settle` runs once the
 * registrar has returned and before anything is counted — the handshake, for a standalone capture,
 * since the consent kit registers write tools only then.
 */
function captureWith(
  register: ConnectorRegistrar,
  attempt: (captured: CapturedTools) => { recorders: Recorders; settle: () => void },
): CapturedTools {
  const failures: unknown[] = [];
  for (const serverFirst of [false, true]) {
    const captured = new CapturedTools();
    const { recorders, settle } = attempt(captured);
    try {
      // The union has three members and only a runtime probe can say which one
      // this connector is, so the call is made through one widened signature.
      const call = register as (a: unknown, b: unknown) => void;
      if (serverFirst) {
        call(recorders.server, recorders.server);
      } else {
        call(recorders.reg, recorders.server);
      }
      settle();
      if (captured.names().length > 0) {
        return captured;
      }
    } catch (err) {
      failures.push(err);
    }
  }
  // Report the connector's OWN failure, not the probe's. A wrong guess about
  // the argument order fails inside the SDK with a fixed message, and throwing
  // that would mask the real reason — a connector whose registration reads
  // configuration would report "expected MCP server with .tool" instead of
  // naming the variable it actually needs.
  const real = failures.find((e) => !isWrongArgumentShape(e));
  if (real !== undefined) {
    throw real;
  }
  if (failures.length > 0) {
    throw failures[0];
  }
  throw new Error("register…Tools registered no tools");
}
