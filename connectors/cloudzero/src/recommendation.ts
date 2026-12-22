import { finiteNumber, type Recommendation, textOrNull } from "../../../shared/cost-kit.ts";
import { asRecord } from "../../../shared/search-filter.ts";

/**
 * A CloudZero Optimize recommendation: the cost kit's recommendation, plus CloudZero's effort,
 * linked work item and 30-day figures. Built from an allow-list: CloudZero's `metadata`,
 * `suggested_actions`, `cost_graph_filters` and `last_updated_reason` (free text a person wrote)
 * are never returned.
 */
export type CloudzeroRecommendation = Recommendation & {
  readonly effort: string | null;
  readonly workItem: string | null;
  readonly costImpactLast30Days: number | null;
  readonly realizedSavingsLast30Days: number | null;
};

export const RECOMMENDATION_STATUSES = [
  "not_started",
  "in_progress",
  "addressed",
  "ignored",
] as const;

function first(value: unknown): string | null {
  return Array.isArray(value) ? textOrNull(value[0]) : null;
}

function epochText(value: unknown): string | null {
  const n = finiteNumber(value);
  return n === null ? textOrNull(value) : String(n);
}

/** The recommendation in `raw`, or null when it has no `recommendation_id`. */
export function cloudzeroRecommendation(raw: unknown): CloudzeroRecommendation | null {
  const record = asRecord(raw);
  const id = textOrNull(record?.["recommendation_id"]);
  if (record === undefined || id === null) return null;
  const impact = finiteNumber(record["cost_impact_last_30_days"]);
  return {
    id,
    provider: first(record["cloud_provider"]),
    accountId: first(record["account"]),
    service: first(record["service"]),
    resource: textOrNull(record["resource_name"]) ?? textOrNull(record["resource"]),
    description: textOrNull(record["title"]),
    type: textOrNull(record["recommendation_type_id"]),
    category: textOrNull(record["category"]),
    saving: { amount: impact, period: "month", currency: null },
    resourcesAffected: null,
    createdAt: epochText(record["created"]),
    documentationUrl: null,
    status: textOrNull(record["status"]),
    effort: textOrNull(record["effort"]),
    workItem: textOrNull(record["work_item"]),
    costImpactLast30Days: impact,
    realizedSavingsLast30Days: finiteNumber(record["realized_savings_last_30_days"]),
  };
}
