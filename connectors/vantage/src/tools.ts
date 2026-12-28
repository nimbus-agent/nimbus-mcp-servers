import { type ConsentServer, createWriteToolRegistrar } from "../../../shared/consent-kit.ts";
import { cliDay } from "../../../shared/cost-kit.ts";
import { createRegisterSimpleTool, createZodToolRegistrar } from "../../../shared/mcp-tool-kit.ts";
import { registerAnomalyAlertReads } from "./tools/anomaly-alerts.ts";
import { registerBudgetWrites } from "./tools/budget-writes.ts";
import { registerBudgetReads } from "./tools/budgets.ts";
import { registerCostList, registerCostReportGet } from "./tools/costs.ts";
import {
  registerRecommendationList,
  registerRecommendationSearch,
} from "./tools/recommendations.ts";
import { createVantageApi, type VantageDeps } from "./tools/rest.ts";

export { TOKEN, tokenArg } from "./tools/args.ts";
export { orNotFound, type VantageDeps, vantageStatus } from "./tools/rest.ts";

/** Tool names exposed by this connector — for contract/introspection tests. */
export const VANTAGE_TOOL_NAMES = [
  "vantage_cost_list",
  "vantage_recommendation_list",
  "vantage_cost_get",
  "vantage_search",
  "vantage_budget_list",
  "vantage_budget_get",
  "vantage_anomaly_alert_list",
  "vantage_anomaly_alert_get",
  "vantage_budget_create",
  "vantage_budget_update",
  "vantage_budget_delete",
] as const;

const realDeps: VantageDeps = {
  now: () => Date.now(),
  sleep: (ms) =>
    new Promise<void>((resolve) => {
      setTimeout(resolve, ms);
    }),
};

/** The server the tools register on: the consent kit's, as `createConnectorServer` builds it. */
export type VantageServer = ConsentServer & { tool: (...args: never) => unknown };

export function registerVantageTools(server: VantageServer): void {
  registerVantageToolsWith(server, realDeps);
}

/** {@link registerVantageTools} with the clock seams injected, for tests. */
export function registerVantageToolsWith(server: VantageServer, deps: VantageDeps): void {
  const reg = createZodToolRegistrar(createRegisterSimpleTool(server));
  const registerWriteTool = createWriteToolRegistrar(server, {
    connector: "vantage",
    scopeEnv: "NIMBUS_MCP_VANTAGE_WRITE_SCOPE",
    scopeKinds: ["budget", "workspace"],
  });
  const { get, send } = createVantageApi(deps);
  /** Today's UTC day, which a budget's current period is judged against. */
  const today = (): string => cliDay(deps.now());

  registerCostList(reg, get, deps.now);
  registerRecommendationList(reg, get);
  registerCostReportGet(reg, get);
  registerRecommendationSearch(reg, get);
  registerBudgetReads(reg, get, today);
  registerAnomalyAlertReads(reg, get);
  registerBudgetWrites({ registerWriteTool, get, send, today });
}
