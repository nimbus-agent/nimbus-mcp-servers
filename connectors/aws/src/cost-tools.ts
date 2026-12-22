/**
 * The aws connector's cost tools: Cost Explorer, Budgets, cost anomalies, cost-allocation tags and
 * Cost Optimization Hub, in the cost kit's shapes. Registered by `registerAwsTools` with its own two
 * registrars, so every write here goes through the same consent gate as the connector's other
 * writes. Design: docs/superpowers/specs/2026-12-20-cost-connectors-design.md (step 1).
 *
 * Every JSON structure reaches the CLI as `file://<path>` in a scratch directory that is removed
 * however the call ends; a caller value never becomes a JSON argument.
 */

import {
  registerAllocationTagReads,
  registerAllocationTagWrites,
} from "./cost-tools/allocation-tags.ts";
import { registerAnomalyMonitorWrites } from "./cost-tools/anomaly-monitor-writes.ts";
import { registerAnomalyReads } from "./cost-tools/anomaly-reads.ts";
import { registerAnomalySubscriptionWrites } from "./cost-tools/anomaly-subscription-writes.ts";
import { budgetAccess, registerBudgetReads, registerBudgetWrites } from "./cost-tools/budgets.ts";
import type { AwsCostToolDeps } from "./cost-tools/cli.ts";
import { registerRecommendationReads } from "./cost-tools/recommendations.ts";
import { registerSpendReads } from "./cost-tools/spend.ts";

export { monitorArn, subscriptionArn } from "./cost-tools/anomaly-args.ts";
export { type AwsCostToolDeps, COST_REGION, withScratchJson } from "./cost-tools/cli.ts";

/** Registers the cost tools. The order of these calls is the order of the tool list. */
export function registerAwsCostTools(deps: AwsCostToolDeps): void {
  const budgets = budgetAccess(deps);
  registerRecommendationReads(deps);
  registerAllocationTagReads(deps);
  registerBudgetReads(deps, budgets);
  registerAnomalyReads(deps);
  registerSpendReads(deps);
  registerBudgetWrites(deps, budgets);
  registerAnomalyMonitorWrites(deps);
  registerAnomalySubscriptionWrites(deps);
  registerAllocationTagWrites(deps);
}
