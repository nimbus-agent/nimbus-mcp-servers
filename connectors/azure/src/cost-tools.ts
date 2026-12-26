/**
 * The azure connector's cost tools: Cost Management spend, budgets and Advisor cost
 * recommendations, in the cost kit's shapes. Registered by `registerAzureTools` with its own two
 * registrars, so every write here goes through the same consent gate as the connector's other
 * writes. Design: docs/superpowers/specs/2026-12-20-cost-connectors-design.md (step 2); plan:
 * docs/superpowers/plans/2026-12-21-cost-step-2-azure.md.
 *
 * These tools call the ARM REST API over HTTPS (`arm.ts`), not the az CLI, with the client
 * `registerAzureTools` gives them.
 */
import type { WriteToolRegistrar } from "../../../shared/consent-kit.ts";
import type { createZodToolRegistrar } from "../../../shared/mcp-tool-kit.ts";
import { armClient } from "./arm.ts";
import { registerAdvisorWrites } from "./cost-tools/advisor-writes.ts";
import { registerBudgetReads, registerBudgetWrites } from "./cost-tools/budgets.ts";
import type { AzureCostToolDeps } from "./cost-tools/calls.ts";
import { registerRecommendationReads } from "./cost-tools/recommendations.ts";
import { registerSpendReads } from "./cost-tools/spend.ts";

export {
  type AzureCostToolDeps,
  armFailure,
  armOrExplain,
  armOrNotFound,
} from "./cost-tools/calls.ts";

/**
 * The registrars come in one object, as `aws` passes them: the gateway's write scan follows a
 * registrar passed that way, and not one passed as a positional argument.
 */
export function registerAzureCostTools(
  registrars: {
    readonly reg: ReturnType<typeof createZodToolRegistrar>;
    readonly registerWriteTool: WriteToolRegistrar;
  },
  deps?: AzureCostToolDeps,
): void {
  const context = { ...registrars, ...(deps ?? { arm: armClient(), now: Date.now }) };
  // The order of these calls is the order of the tool list.
  registerSpendReads(context);
  registerBudgetReads(context);
  registerRecommendationReads(context);
  registerBudgetWrites(context);
  registerAdvisorWrites(context);
}
