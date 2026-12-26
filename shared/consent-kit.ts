/**
 * consent-kit — the one way a connector registers a tool that changes something, or that prepares
 * such a change. The write registrar is declared here; the pieces are in `consent-kit/`, and the
 * steps of a standalone write, in order, are in `consent-kit/consent-steps.ts`.
 *
 * `createWriteToolRegistrar` is declared in THIS file, not re-exported into it: the gateway reads
 * this package's source to list every write tool, and roots that scan at this declaration.
 */

import type { McpListResult, ZodObjectSchema } from "@nimbus-dev/sdk/connector-kit";
import { type McpToolContext, requestDigest } from "@nimbus-dev/sdk/mcp-server";

import { getConnectorMode } from "./connector-mode.ts";
import { createConsentSteps } from "./consent-kit/consent-steps.ts";
import { createOpenPrompts } from "./consent-kit/open-prompts.ts";
import { clientCanPrompt } from "./consent-kit/question.ts";
import { createConsentContext, type RegistrarConfig } from "./consent-kit/record.ts";
import {
  type ConsentServer,
  isLayerServer,
  notBuiltByFactory,
  parseWith,
  registerOnGateway,
} from "./consent-kit/server.ts";
import { createSessionBudget } from "./consent-kit/session-budget.ts";
import { createTargetTurns } from "./consent-kit/target-turns.ts";
import {
  type WriteToolConfig,
  type WriteToolRegistrar,
  writeAnnotations,
} from "./consent-kit/write-config.ts";

export { CONSENT_TTL_MS, MAX_PENDING_CONSENTS } from "./consent-kit/open-prompts.ts";
export {
  createPrepareToolRegistrar,
  type PrepareToolConfig,
  type PrepareToolRegistrar,
} from "./consent-kit/prepare-registrar.ts";
export { clientCanPrompt } from "./consent-kit/question.ts";
export {
  CONSENT_SERVER_CAPABILITIES,
  type ConsentServer,
  type GatewayConsentServer,
  type ToolHandle,
} from "./consent-kit/server.ts";
export type { WriteToolConfig, WriteToolRegistrar } from "./consent-kit/write-config.ts";

/**
 * Build a connector's write-tool registrar.
 *
 * In `"gateway"` mode the raw handler is registered: `executor.ts` (I2) is the gate there, client
 * capabilities are irrelevant, and the connector adds nothing.
 *
 * In `"standalone"` mode each write tool is registered behind the consent steps below, on the
 * layer server, and asks the human through the client with an input request. One handler serves
 * both MCP eras: a client of revision 2026-07-28 is answered `input_required` and retries the call
 * with its answer; a client that opened with `initialize` is sent the older `elicitation/create`
 * request by the layer, which then runs the handler again.
 *
 * Default-DENY listing: a write tool is in `tools/list` only for a client that declared it can
 * prompt a person, and only while write budget is left. It is always CALLABLE, so a call from a
 * client that was never listed it, or after the budget ran out, still reaches the handler and is
 * refused and RECORDED rather than answered as an unknown tool.
 */
export function createWriteToolRegistrar(
  server: ConsentServer,
  cfg: RegistrarConfig,
): WriteToolRegistrar {
  const mode = getConnectorMode();

  const context = createConsentContext(server, cfg);
  const budget = createSessionBudget(context.record);
  const prompts = createOpenPrompts(context.record);
  const inTurn = createTargetTurns();

  if (mode === "standalone") {
    if (!isLayerServer(server)) throw notBuiltByFactory(cfg.connector);
    // An empty scope denies every mutation, which is the correct default but looks identical to a
    // broken connector from the outside. Say so on stderr — safe for a stdio server, whose
    // PROTOCOL channel is stdout; writing this to stdout would corrupt the JSON-RPC stream.
    if (context.scope.length === 0) {
      process.stderr.write(
        `nimbus-connector ${cfg.connector}: ${cfg.scopeEnv} is unset or empty, so every write tool ` +
          `will refuse. Set it to a comma-separated list of ${cfg.scopeKinds.join("|")}:value ` +
          "terms to enable writes.\n",
      );
    }
  }

  return <T>(
    name: string,
    toolCfg: WriteToolConfig<T>,
    description: string,
    schema: ZodObjectSchema<T>,
    handler: (args: T) => Promise<McpListResult>,
  ): void => {
    // Checked at REGISTRATION, not on first call: a missing capture on a destructive tool is a
    // programming error, and it must surface at boot rather than on the one call that needed it.
    if (!toolCfg.recoverable && toolCfg.capturePreState === undefined) {
      throw new Error(
        `${name}: capturePreState is required when recoverable is false — an unrecoverable ` +
          "mutation must record enough pre-state to be undone",
      );
    }

    if (mode === "gateway" || !isLayerServer(server)) {
      // Gateway mode. (A standalone connector without a layer server threw above.)
      if (isLayerServer(server)) {
        throw new Error(
          `nimbus-connector ${cfg.connector}: gateway mode needs the upstream server`,
        );
      }
      registerOnGateway(server, name, description, schema, handler);
      return;
    }

    const { ask, perform } = createConsentSteps({
      name,
      toolCfg,
      handler,
      scopeEnv: cfg.scopeEnv,
      context,
      budget,
      prompts,
      inTurn,
    });

    const handle = server.registerTool(
      name,
      {
        description,
        inputSchema: schema.shape,
        annotations: writeAnnotations(toolCfg),
        listed: (client) => clientCanPrompt(client.clientCapabilities),
      },
      (raw: unknown, ctx: McpToolContext) => {
        const args = parseWith(schema, raw);
        // Over the arguments as JSON, which is what a client sends again on its retry.
        const digest = requestDigest(name, JSON.parse(JSON.stringify(args)) as unknown);
        const retry = ctx.requestState !== undefined || ctx.inputResponses !== undefined;
        return retry ? perform(args, prompts.redeem(digest, ctx)) : ask(args, digest, ctx);
      },
    );
    budget.listWhileLeft(handle);
  };
}
