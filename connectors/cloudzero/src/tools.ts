import { type ConsentServer, createWriteToolRegistrar } from "../../../shared/consent-kit.ts";
import type { JsonFetch } from "../../../shared/env-json-api.ts";
import { createRegisterSimpleTool, createZodToolRegistrar } from "../../../shared/mcp-tool-kit.ts";
import { type CloudzeroClients, cloudzeroClients } from "./client.ts";
import { registerBudgetWrites } from "./tools/budget-writes.ts";
import { registerBudgetReads } from "./tools/budgets.ts";
import { registerCostTools } from "./tools/cost.ts";
import { registerInsightReads, registerInsightWrites } from "./tools/insights.ts";
import {
  registerRecommendationReads,
  registerRecommendationWrites,
} from "./tools/recommendations.ts";
import { registerViewTools } from "./tools/views.ts";

export { RECOMMENDATION_TEST_MODE_REFUSAL } from "./tools/recommendations.ts";
export { unconfirmed } from "./tools/writes.ts";

/** Tool names exposed by this connector — for contract/introspection tests. */
export const CLOUDZERO_TOOL_NAMES = [
  "cloudzero_cost_list",
  "cloudzero_dimension_list",
  "cloudzero_view_list",
  "cloudzero_view_get",
  "cloudzero_budget_list",
  "cloudzero_budget_get",
  "cloudzero_insight_list",
  "cloudzero_insight_get",
  "cloudzero_recommendation_list",
  "cloudzero_recommendation_get",
  "cloudzero_budget_create",
  "cloudzero_budget_update",
  "cloudzero_budget_delete",
  "cloudzero_insight_update",
  "cloudzero_recommendation_update",
] as const;

/** The server the tools register on: the consent kit's shape plus the read registrar's. */
export type CloudzeroServer = ConsentServer & { tool: (...args: never) => unknown };

export interface CloudzeroDeps {
  readonly fetch?: JsonFetch;
  /** The clock, for the cost window. */
  readonly now?: () => number;
}

export function registerCloudzeroTools(server: CloudzeroServer): void {
  registerCloudzeroToolsWith(server, {});
}

/** {@link registerCloudzeroTools} with the fetch seam injected, for tests. */
export function registerCloudzeroToolsWith(server: CloudzeroServer, deps: CloudzeroDeps): void {
  const reg = createZodToolRegistrar(createRegisterSimpleTool(server));
  const clients = cloudzeroClients(deps.fetch);
  const { testable, plain } = clients;
  const now = deps.now ?? Date.now;

  registerCostTools(reg, plain, now);
  registerViewTools(reg, testable);
  registerBudgetReads(reg, testable, now);
  registerInsightReads(reg, testable);
  registerRecommendationReads(reg, plain);
  registerWrites(server, clients, now);
}

function registerWrites(
  server: CloudzeroServer,
  clients: CloudzeroClients,
  now: () => number,
): void {
  const registerWriteTool = createWriteToolRegistrar(server, {
    connector: "cloudzero",
    scopeEnv: "NIMBUS_MCP_CLOUDZERO_WRITE_SCOPE",
    scopeKinds: ["view", "budget", "insight", "recommendation"],
  });
  const { testable, plain } = clients;
  // The registrar travels inside an object: the gateway's write scan follows that shape, not a
  // positional argument (scripts/write-registration-shape.test.ts).
  registerBudgetWrites({ registerWriteTool, testable, now });
  registerInsightWrites({ registerWriteTool, testable });
  registerRecommendationWrites({ registerWriteTool, plain });
}
