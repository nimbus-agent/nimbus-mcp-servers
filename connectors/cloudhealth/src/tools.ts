import { type ConsentServer, createWriteToolRegistrar } from "../../../shared/consent-kit.ts";
import type { JsonFetch } from "../../../shared/env-json-api.ts";
import { createRegisterSimpleTool, createZodToolRegistrar } from "../../../shared/mcp-tool-kit.ts";
import { cloudhealthClient } from "./client.ts";
import { registerAnomalyTools } from "./tools/anomalies.ts";
import { registerBudgetWrites } from "./tools/budget-writes.ts";
import { registerBudgetReads } from "./tools/budgets.ts";
import { registerCostTools } from "./tools/costs.ts";
import { registerFeedbackWrite } from "./tools/feedback.ts";
import { registerPerspectiveTools } from "./tools/perspectives.ts";
import { registerRecommendationTools } from "./tools/recommendations.ts";

/** Tool names exposed by this connector — for contract/introspection tests. */
export const CLOUDHEALTH_TOOL_NAMES = [
  "cloudhealth_cost_list",
  "cloudhealth_cost_dimension_list",
  "cloudhealth_perspective_list",
  "cloudhealth_perspective_get",
  "cloudhealth_cost_anomaly_list",
  "cloudhealth_cost_anomaly_get",
  "cloudhealth_recommendation_list",
  "cloudhealth_budget_list",
  "cloudhealth_budget_get",
  "cloudhealth_budget_create",
  "cloudhealth_budget_update",
  "cloudhealth_budget_delete",
  "cloudhealth_cost_anomaly_feedback_update",
] as const;

/** The server the tools register on: the consent kit's shape plus the read registrar's. */
export type CloudhealthServer = ConsentServer & { tool: (...args: never) => unknown };

export interface CloudhealthDeps {
  readonly fetch?: JsonFetch;
  /** The clock, for the token's life, the default window and the current month. */
  readonly now?: () => number;
}

export function registerCloudhealthTools(server: CloudhealthServer): void {
  registerCloudhealthToolsWith(server, {});
}

/** {@link registerCloudhealthTools} with the fetch seam and the clock injected, for tests. */
export function registerCloudhealthToolsWith(
  server: CloudhealthServer,
  deps: CloudhealthDeps,
): void {
  const reg = createZodToolRegistrar(createRegisterSimpleTool(server));
  const now = deps.now ?? Date.now;
  const client = cloudhealthClient({ fetch: deps.fetch, now });

  registerCostTools(reg, client, now);
  registerPerspectiveTools(reg, client);
  registerAnomalyTools(reg, client);
  registerRecommendationTools(reg, client);
  registerBudgetReads(reg, client, now);

  const registerWriteTool = createWriteToolRegistrar(server, {
    connector: "cloudhealth",
    scopeEnv: "NIMBUS_MCP_CLOUDHEALTH_WRITE_SCOPE",
    scopeKinds: ["cloud", "budget", "tenant"],
  });
  // The registrar travels inside an object: the gateway's write scan follows that shape, not a
  // positional argument (scripts/write-registration-shape.test.ts).
  registerBudgetWrites({ registerWriteTool, client, now });
  registerFeedbackWrite({ registerWriteTool, client });
}
