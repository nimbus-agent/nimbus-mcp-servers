/**
 * AWS Cost Optimization Hub (`aws cost-optimization-hub`) recommendations in the cost kit's
 * recommendation shape. Written from the API reference
 * (https://docs.aws.amazon.com/aws-cost-management/latest/APIReference/API_CostOptimizationHub_Recommendation.html);
 * the reply shape is UNVERIFIED against a live account.
 */
import { isRecord } from "../../../shared/cli-json-kit.ts";
import {
  currencyOrNull,
  finiteNumber,
  type Recommendation,
  textOrNull,
} from "../../../shared/cost-kit.ts";

/** A timestamp the CLI may print as text or as epoch seconds, as text. */
function timestampText(v: unknown): string | null {
  if (typeof v === "number" && Number.isFinite(v) && Math.abs(v * 1000) <= 8.64e15) {
    return new Date(v * 1000).toISOString();
  }
  return textOrNull(v);
}

/** What the recommendation does, from its action, resource type and the two summaries. */
function describe(r: Record<string, unknown>): string | null {
  const action = textOrNull(r["actionType"]);
  const type = textOrNull(r["currentResourceType"]);
  const from = textOrNull(r["currentResourceSummary"]);
  const to = textOrNull(r["recommendedResourceSummary"]);
  const head = [action, type].filter((x) => x !== null).join(" ");
  if (head === "") return null;
  return from !== null && to !== null ? `${head}: ${from} → ${to}` : head;
}

/**
 * One recommendation, or null without an id. The saving is the monthly estimate AWS reports, a JSON
 * number or null; one resource per recommendation.
 */
export function cohRecommendation(raw: unknown): Recommendation | null {
  if (!isRecord(raw)) return null;
  const id = textOrNull(raw["recommendationId"]);
  if (id === null) return null;
  return {
    id,
    provider: "aws",
    accountId: textOrNull(raw["accountId"]),
    service: textOrNull(raw["currentResourceType"]),
    resource: textOrNull(raw["resourceArn"]) ?? textOrNull(raw["resourceId"]),
    description: describe(raw),
    type: textOrNull(raw["actionType"]),
    category: textOrNull(raw["source"]),
    saving: {
      amount: finiteNumber(raw["estimatedMonthlySavings"]),
      period: "month",
      currency: currencyOrNull(raw["currencyCode"]),
    },
    resourcesAffected: 1,
    createdAt: timestampText(raw["lastRefreshTimestamp"]),
    documentationUrl: null,
    status: null,
  };
}
