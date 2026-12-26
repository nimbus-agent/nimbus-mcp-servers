/**
 * The standalone connector server: the surface connectors already use (`registerTool`, a handle
 * with `disable()`, `connect()`), built on `@nimbus-dev/sdk/mcp-server` instead of the upstream MCP
 * SDK. One process then answers a client of MCP revision 2026-07-28 and a client that opens with
 * `initialize`.
 *
 * Only `shared/connector-server.ts` builds one, and only in standalone mode. A connector bundled in
 * the Nimbus gateway sets gateway mode and keeps the upstream server; the signed Readwise extension
 * does not set it, so it runs on this one.
 */
import {
  createMcpServer,
  McpInputRequired,
  type McpJsonObject,
  type McpServer,
  McpStateError,
  type McpTool,
  type McpToolContext,
  McpToolError,
  type McpToolResult,
  serveStdio,
} from "@nimbus-dev/sdk/mcp-server";
import { z } from "zod";
import { showHiddenChars } from "./control-chars.ts";
import { scrubErrorText } from "./error-text.ts";
import {
  limitFor,
  MAX_RESULT_BYTES_ENV,
  oversizeErrorMessage,
  oversizeMessage,
  parseMaxResultBytes,
  resultBytes,
} from "./result-size-limit.ts";

/** What a tool callback may return: a result, or (the consent kit only) a request for input. */
export type LayerToolReturn = McpToolResult | McpInputRequired;

export type LayerToolCallback = (
  args: unknown,
  ctx: McpToolContext,
) => Promise<LayerToolReturn> | LayerToolReturn;

export interface LayerToolConfig {
  readonly description?: string;
  /** A zod raw shape, as connectors pass to the upstream `registerTool`. */
  readonly inputSchema?: unknown;
  readonly annotations?: McpJsonObject;
  /**
   * Whether `tools/list` shows this tool to the client behind a request. Default: always. It
   * decides LISTING only: a tool is callable whether or not it is listed, so its handler still
   * answers, and records, a call that names it.
   */
  readonly listed?: (client: { readonly clientCapabilities: McpJsonObject }) => boolean;
}

/** `disable()` takes the tool out of `tools/list`. It stays callable (see `listed`). */
export interface LayerToolHandle {
  disable(): void;
}

export interface LayerServer {
  registerTool(name: string, config: LayerToolConfig, cb: LayerToolCallback): LayerToolHandle;
  /**
   * The upstream server's older four-argument form, which `createRegisterSimpleTool` of the SDK's
   * connector kit binds to: every read tool is registered through it.
   */
  tool(
    name: string,
    description: string,
    inputShape: Record<string, unknown>,
    handler: LayerToolCallback,
  ): LayerToolHandle;
  /**
   * Starts serving on this process's stdio and resolves once it is serving, as the upstream
   * `connect` does. The process then lives for as long as its stdin does.
   */
  connect(): Promise<void>;
  /** The underlying layer server, for a test that drives a connection without stdio. */
  readonly layer: McpServer;
  /**
   * The tools a request is answered with: for `list`, those not disabled whose `listed` says yes
   * for that client; for `call`, every registered tool. It IS the rule the layer is given.
   */
  toolsFor(
    purpose: "list" | "call",
    client: { readonly clientCapabilities: McpJsonObject },
  ): McpTool[];
}

export interface LayerServerOptions {
  readonly instructions?: string;
  /**
   * The most one tool result may weigh, in UTF-8 bytes (`shared/result-size-limit.ts`). Default:
   * what `NIMBUS_MCP_MAX_RESULT_BYTES` says, or 4 MiB. For a test; a connector does not pass it.
   */
  readonly maxResultBytes?: number;
}

type Registered = {
  readonly tool: McpTool;
  readonly listed: NonNullable<LayerToolConfig["listed"]>;
  disabled: boolean;
};

function isShape(value: unknown): value is Record<string, z.core.$ZodType> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The message of whatever was thrown, which need not be an `Error`. */
function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** A result whose text carries no hidden character from a service to the model that reads it. */
function withVisibleText(result: LayerToolReturn): LayerToolReturn {
  if (!("content" in result) || !Array.isArray(result.content)) return result;
  const content = result.content.map((block) =>
    block.type === "text" && typeof block["text"] === "string"
      ? { ...block, text: showHiddenChars(block["text"]) }
      : block,
  );
  return { ...result, content } as LayerToolReturn;
}

/**
 * Tools of the read registrar that a client must not be told are read-only. `pulumi preview` changes
 * no infrastructure, but it runs the program in the folder it is given, which can do anything the
 * user can.
 */
const READS_THAT_RUN_CODE: ReadonlySet<string> = new Set(["iac_pulumi_preview"]);

export function createLayerServer(
  info: { readonly name: string; readonly version: string },
  options: LayerServerOptions = {},
): LayerServer {
  const tools = new Map<string, Registered>();
  // Read once, here: an invalid value stops the connector as it starts, as the write budget's does.
  const maxResultBytes =
    options.maxResultBytes ?? parseMaxResultBytes(process.env[MAX_RESULT_BYTES_ENV]);

  const toolsFor: LayerServer["toolsFor"] = (purpose, client) => {
    const out: McpTool[] = [];
    for (const entry of tools.values()) {
      // Every registered tool can be CALLED. Listing is the only thing a tool's `listed`
      // predicate and its handle's `disable()` decide.
      if (purpose === "call" || (!entry.disabled && entry.listed(client))) out.push(entry.tool);
    }
    return out;
  };

  const layer = createMcpServer({
    name: info.name,
    version: info.version,
    ...(options.instructions === undefined ? {} : { instructions: options.instructions }),
    tools: (ctx) => toolsFor(ctx.purpose, ctx),
  });

  function registerTool(
    name: string,
    config: LayerToolConfig,
    cb: LayerToolCallback,
  ): LayerToolHandle {
    if (tools.has(name)) throw new Error(`Tool ${name} is already registered`);
    const shape = isShape(config.inputSchema) ? z.object(config.inputSchema) : undefined;
    const inputSchema: McpJsonObject =
      shape === undefined
        ? { type: "object" }
        : // draft-07 with the input side of each schema: what the upstream SDK listed.
          (z.toJSONSchema(shape, { target: "draft-7", io: "input" }) as McpJsonObject);
    const definition: McpTool = {
      name,
      description: config.description ?? "",
      inputSchema,
      ...(config.annotations === undefined ? {} : { annotations: config.annotations }),
      handler: async (args, ctx) => {
        let parsed: unknown = args;
        if (shape !== undefined) {
          // The layer sends a schema and enforces nothing, so the arguments are checked here, as
          // the upstream server checked them, and only the members the shape names go on.
          const result = shape.safeParse(args);
          if (!result.success) {
            throw new McpToolError(`Invalid arguments for tool ${name}: ${result.error.message}`);
          }
          parsed = result.data;
        }
        let returned: LayerToolReturn;
        try {
          // Made visible first, so that what is weighed below is what is sent.
          returned = withVisibleText(await cb(parsed, ctx));
        } catch (e) {
          // A request state that failed verification is a protocol error; the layer answers it.
          if (e instanceof McpStateError) throw e;
          // Everything else reaches the client with its own message, as it did on the upstream
          // server: a connector's thrown text is its diagnostic ("GitHub API 404"), and for a
          // write it can be the only word that the write RAN ("ran, but recording that it ran
          // failed"). The layer's default, `Tool failed`, would hide exactly that. What it does
          // not keep is a credential or a local path the text picked up from an upstream reply,
          // a CLI's stderr or a library's error: `scrubErrorText` replaces those.
          throw new McpToolError(showHiddenChars(scrubErrorText(messageOf(e))));
        }
        // After the catch, not inside it: this message is ours and is sent as written. A request
        // for input (the consent kit's) is not a result and is passed on.
        if (!(returned instanceof McpInputRequired)) {
          const bytes = resultBytes(returned);
          const limit = limitFor(name, maxResultBytes);
          if (bytes > limit) {
            const say = returned.isError === true ? oversizeErrorMessage : oversizeMessage;
            throw new McpToolError(say(name, bytes, limit));
          }
        }
        return returned;
      },
    };
    const entry: Registered = {
      tool: definition,
      listed: config.listed ?? ((): boolean => true),
      disabled: false,
    };
    tools.set(name, entry);
    return {
      disable: (): void => {
        entry.disabled = true;
      },
    };
  }

  function connect(): Promise<void> {
    // Read once, here: what this process's stdio is when the server starts is what it serves on.
    const input = process.stdin;
    const output = process.stdout;
    void serveStdio(layer, {
      input,
      write: (line) => {
        output.write(line);
      },
    }).catch((e: unknown) => {
      // stderr is safe: the protocol channel is stdout.
      process.stderr.write(
        `nimbus-connector ${info.name}: the MCP connection failed: ${messageOf(e)}\n`,
      );
      process.exitCode = 1;
    });
    return Promise.resolve();
  }

  // The four-argument form is the read registrar's: every tool that changes something goes
  // through the consent kit's `registerTool` call instead. So a client is told this one only
  // reads, and can tell it from a write without guessing from its name
  // (`READS_THAT_RUN_CODE` is the exception).
  const tool: LayerServer["tool"] = (name, description, inputShape, handler) =>
    registerTool(
      name,
      {
        description,
        inputSchema: inputShape,
        annotations: { readOnlyHint: !READS_THAT_RUN_CODE.has(name) },
      },
      handler,
    );

  return { registerTool, tool, connect, layer, toolsFor };
}
