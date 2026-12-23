import { type ConsentServer, createWriteToolRegistrar } from "../../../shared/consent-kit.ts";
import type { JsonFetch } from "../../../shared/env-json-api.ts";
import { createRegisterSimpleTool, createZodToolRegistrar } from "../../../shared/mcp-tool-kit.ts";
import { flexeraClient } from "./client.ts";
import { registerAnomalyTools } from "./tools/anomalies.ts";
import { registerBudgetWrites } from "./tools/budget-writes.ts";
import { registerBudgetReads } from "./tools/budgets.ts";
import { registerCostTools } from "./tools/costs.ts";
import {
  registerRecommendationReads,
  registerRecommendationWrite,
} from "./tools/recommendations.ts";

/** Tool names exposed by this connector — for contract/introspection tests. */
export const FLEXERA_TOOL_NAMES = [
  "flexera_cost_list",
  "flexera_cost_dimension_list",
  "flexera_cost_metric_list",
  "flexera_billing_center_list",
  "flexera_cost_anomaly_list",
  "flexera_recommendation_list",
  "flexera_recommendation_get",
  "flexera_budget_list",
  "flexera_budget_get",
  "flexera_budget_report_get",
  "flexera_budget_create",
  "flexera_budget_update",
  "flexera_budget_delete",
  "flexera_recommendation_update",
] as const;

/** The server the tools register on: the consent kit's shape plus the read registrar's. */
export type FlexeraServer = ConsentServer & { tool: (...args: never) => unknown };

export interface FlexeraDeps {
  readonly fetch?: JsonFetch;
  /** The clock, for the token's life, the default windows and the current month. */
  readonly now?: () => number;
}

export function registerFlexeraTools(server: FlexeraServer): void {
  registerFlexeraToolsWith(server, {});
}

/** {@link registerFlexeraTools} with the fetch seam and the clock injected, for tests. */
export function registerFlexeraToolsWith(server: FlexeraServer, deps: FlexeraDeps): void {
  const reg = createZodToolRegistrar(createRegisterSimpleTool(server));
  const now = deps.now ?? Date.now;
  const client = flexeraClient({ fetch: deps.fetch, now });

  registerCostTools(reg, client, now);
  registerAnomalyTools(reg, client, now);
  registerRecommendationReads(reg, client);
  registerBudgetReads(reg, client, now);

  const registerWriteTool = createWriteToolRegistrar(server, {
    connector: "flexera",
    scopeEnv: "NIMBUS_MCP_FLEXERA_WRITE_SCOPE",
    scopeKinds: ["org", "budget", "recommendation"],
  });
  // The registrar travels inside an object: the gateway's write scan follows that shape, not a
  // positional argument (scripts/write-registration-shape.test.ts).
  registerBudgetWrites({ registerWriteTool, client });
  registerRecommendationWrite({ registerWriteTool, client, now });
}
