/**
 * The gcp connector's cost tools: spend from the BigQuery billing export, Billing Budget API
 * budgets and Recommender cost recommendations, in the cost kit's shapes. Registered by
 * `registerGcpTools` with its own two registrars, so every write here goes through the same consent
 * gate as the connector's other writes. Design: docs/superpowers/specs/2026-12-20-cost-connectors-design.md
 * (step 3); plan: docs/superpowers/plans/2026-12-21-cost-step-3-gcp.md.
 *
 * These tools call Google's REST APIs over HTTPS (`google-api.ts`), not the gcloud CLI.
 */
import type { WriteToolRegistrar } from "../../../shared/consent-kit.ts";
import type { createZodToolRegistrar } from "../../../shared/mcp-tool-kit.ts";
import { registerBudgetReads, registerBudgetWrites } from "./cost-tools/budgets.ts";
import type { GcpCostToolDeps } from "./cost-tools/calls.ts";
import { registerRecommendationMarks } from "./cost-tools/recommendation-marks.ts";
import { registerRecommendationReads } from "./cost-tools/recommendations.ts";
import { registerSpendReads } from "./cost-tools/spend.ts";
import { googleClient } from "./google-api.ts";

export {
  type GcpCostToolDeps,
  googleFailure,
  googleOrExplain,
  googleOrNotFound,
} from "./cost-tools/calls.ts";

/**
 * The registrars come in one object, as `aws` passes them: the gateway's write scan follows a
 * registrar passed that way, and not one passed as a positional argument.
 */
export function registerGcpCostTools(
  registrars: {
    readonly reg: ReturnType<typeof createZodToolRegistrar>;
    readonly registerWriteTool: WriteToolRegistrar;
  },
  deps?: GcpCostToolDeps,
): void {
  const context = { ...registrars, ...(deps ?? { google: googleClient(), now: Date.now }) };
  // The order of these calls is the order of the tool list.
  registerSpendReads(context);
  registerBudgetReads(context);
  registerRecommendationReads(context);
  registerBudgetWrites(context);
  registerRecommendationMarks(context);
}
