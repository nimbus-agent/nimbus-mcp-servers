import { z } from "zod";
import { type ConsentServer, createWriteToolRegistrar } from "../../../shared/consent-kit.ts";
import type { JsonFetch } from "../../../shared/env-json-api.ts";
import {
  createRegisterSimpleTool,
  createZodToolRegistrar,
  mcpJsonResult as jsonResult,
} from "../../../shared/mcp-tool-kit.ts";
import { datadogClient } from "./client.ts";
import { registerAnomalyTools } from "./tools/anomalies.ts";
import { registerBudgetWrites } from "./tools/budget-writes.ts";
import { registerBudgetReads } from "./tools/budgets.ts";
import { registerCostTools } from "./tools/costs.ts";
import { registerMetadataTools } from "./tools/metadata.ts";
import { registerRecommendationTools } from "./tools/recommendations.ts";

/** Tool names exposed by this connector — for contract/introspection tests. */
export const DATADOG_TOOL_NAMES = [
  "datadog_monitor_list",
  "datadog_incident_list",
  "datadog_cost_list",
  "datadog_cost_metric_list",
  "datadog_cost_tag_key_list",
  "datadog_cost_anomaly_list",
  "datadog_cost_anomaly_get",
  "datadog_cost_recommendation_list",
  "datadog_budget_list",
  "datadog_budget_get",
  "datadog_budget_create",
  "datadog_budget_update",
  "datadog_budget_delete",
] as const;

/** The server the tools register on: the consent kit's shape plus the read registrar's. */
export type DatadogServer = ConsentServer & { tool: (...args: never) => unknown };

export interface DatadogDeps {
  readonly fetch?: JsonFetch;
  /** The clock, for default windows and the current month. */
  readonly now?: () => number;
}

export function registerDatadogTools(server: DatadogServer): void {
  registerDatadogToolsWith(server, {});
}

/** {@link registerDatadogTools} with the fetch seam and the clock injected, for tests. */
export function registerDatadogToolsWith(server: DatadogServer, deps: DatadogDeps): void {
  const reg = createZodToolRegistrar(createRegisterSimpleTool(server));
  const client = datadogClient(deps.fetch);
  const now = deps.now ?? Date.now;

  reg("datadog_monitor_list", "List monitors.", z.object({}), async () =>
    jsonResult(await client.get("/api/v1/monitor")),
  );

  reg(
    "datadog_incident_list",
    "List incidents (v2).",
    z.object({ limit: z.number().int().min(1).max(50).optional() }),
    async (p) => {
      const lim = p.limit ?? 10;
      return jsonResult(await client.get(`/api/v2/incidents?page[size]=${String(lim)}`));
    },
  );

  registerCostTools(reg, client, now);
  registerMetadataTools(reg, client, now);
  registerAnomalyTools(reg, client);
  registerRecommendationTools(reg, client);
  registerBudgetReads(reg, client, now);

  const registerWriteTool = createWriteToolRegistrar(server, {
    connector: "datadog",
    scopeEnv: "NIMBUS_MCP_DATADOG_WRITE_SCOPE",
    scopeKinds: ["site", "budget"],
  });
  // The registrar travels inside an object: the gateway's write scan follows that shape, not a
  // positional argument (scripts/write-registration-shape.test.ts).
  registerBudgetWrites({ registerWriteTool, client, now });
}
