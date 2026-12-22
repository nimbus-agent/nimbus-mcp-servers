import {
  currencyOrNull,
  finiteNumber,
  type Recommendation,
  textOrNull,
} from "../../../shared/cost-kit.ts";
import { asRecord } from "../../../shared/search-filter.ts";

export type DatadogRecommendation = Recommendation & {
  /** Datadog's key for the resource: the same from one daily run to the next, unlike `id`. */
  readonly resourceKey: string | null;
  readonly effort: string | null;
  readonly risk: string | null;
  readonly dailyCost: number | null;
  /** When the daily run that made this row ran. */
  readonly generatedAt: string | null;
};

/** A raw recommendation, or null when it has no id. Its saving stays per day, as Datadog states it. */
export function datadogRecommendation(raw: unknown): DatadogRecommendation | null {
  const row = asRecord(raw);
  const id = textOrNull(row?.["id"]);
  if (id === null) return null;
  const a = asRecord(row?.["attributes"]) ?? {};
  const saving = asRecord(a["potential_daily_savings"]);
  return {
    id,
    provider: textOrNull(a["cloud_provider"]),
    accountId: null,
    service: textOrNull(a["resource_type"]),
    resource: textOrNull(a["resource_id"]),
    description: textOrNull(a["recommender_id"]),
    type: textOrNull(a["recommendation_type"]),
    category: null,
    saving: {
      amount: finiteNumber(saving?.["amount"]),
      period: "day",
      currency: currencyOrNull(saving?.["currency"]),
    },
    resourcesAffected: null,
    createdAt: null,
    documentationUrl: null,
    status: textOrNull(a["status"]),
    resourceKey: textOrNull(a["dd_resource_key"]),
    effort: textOrNull(a["effort"]),
    risk: textOrNull(a["risk"]),
    dailyCost: finiteNumber(asRecord(a["daily_cost"])?.["amount"]),
    generatedAt: textOrNull(a["timestamp"]),
  };
}
