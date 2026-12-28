/** The registrar for prepare tools: reads that a later write is bound to. */

import type { McpListResult, ZodObjectSchema } from "@nimbus-dev/sdk/connector-kit";

import { getConnectorMode } from "../connector-mode.ts";
import { messageOf } from "../error-text.ts";
import { isPrepareToolId } from "../prepare-tool-ids.ts";
import { scopeAllows } from "../write-scope.ts";
import { createConsentContext, type RegistrarConfig, recordFailure, refused } from "./record.ts";
import {
  type ConsentServer,
  isLayerServer,
  notBuiltByFactory,
  parseWith,
  registerOnGateway,
} from "./server.ts";
import { PREPARE_ANNOTATIONS } from "./write-config.ts";

/** What a prepare tool declares: only the scope target, since it mutates nothing. */
export type PrepareToolConfig<T> = {
  /** The scope target this invocation reads on behalf of, checked against the allow-list. */
  readonly scopeTargetOf: (args: T) => { kind: string; value: string };
};

export type PrepareToolRegistrar = <T>(
  name: string,
  cfg: PrepareToolConfig<T>,
  description: string,
  schema: ZodObjectSchema<T>,
  handler: (args: T) => Promise<McpListResult>,
) => void;

/**
 * Build a connector's prepare-tool registrar.
 *
 * A prepare tool reads the state a write is bound to (the head a commit is prepared against) and is
 * called by the gateway BEFORE the write's approval prompt. It is not a write: it is registered
 * under its own registrar so the gateway's manifest scan, which follows the write registrar's data
 * flow, does not list it as one. And it is not an ordinary read either: a tool is accepted only when
 * its name is in {@link PREPARE_TOOL_IDS} (shared/prepare-tool-ids.ts), so the class is one literal
 * list and not a naming convention.
 *
 * In `"gateway"` mode the raw handler is registered: the executor's prepare step is the gate there.
 * In `"standalone"` mode it is registered for EVERY client (a prepare tool prompts no one, so no
 * elicitation capability is needed), behind the same write scope as the writes it serves, and
 * each in-scope run is audited as `prepared`. It spends no write budget and is never taken out of
 * the list by the budget running out: a second prompt before the apply prompt would only train
 * click-through.
 */
export function createPrepareToolRegistrar(
  server: ConsentServer,
  cfg: RegistrarConfig,
): PrepareToolRegistrar {
  const { scope, record } = createConsentContext(server, cfg);
  const mode = getConnectorMode();

  return <T>(
    name: string,
    toolCfg: PrepareToolConfig<T>,
    description: string,
    schema: ZodObjectSchema<T>,
    handler: (args: T) => Promise<McpListResult>,
  ): void => {
    if (!isPrepareToolId(name)) {
      throw new Error(
        `${name}: not a listed prepare tool — add the id to PREPARE_TOOL_IDS in ` +
          "shared/prepare-tool-ids.ts, or register it as a read or a write",
      );
    }

    if (!isLayerServer(server)) {
      if (mode === "standalone") throw notBuiltByFactory(cfg.connector);
      registerOnGateway(server, name, description, schema, handler);
      return;
    }

    const guarded = async (args: T): Promise<McpListResult> => {
      const target = toolCfg.scopeTargetOf(args);
      if (!scopeAllows(scope, target.kind, target.value)) {
        await record(name, "refused", { reason: "out of scope", target });
        return refused(`out of scope: ${target.kind}:${target.value} is not in ${cfg.scopeEnv}`);
      }
      let result: McpListResult;
      try {
        result = await handler(args);
      } catch (e) {
        return recordFailure(record, name, { target, error: messageOf(e) }, e);
      }
      await record(name, "prepared", { target });
      return result;
    };
    server.registerTool(
      name,
      { description, inputSchema: schema.shape, annotations: PREPARE_ANNOTATIONS },
      (raw: unknown) => guarded(parseWith(schema, raw)),
    );
  };
}
