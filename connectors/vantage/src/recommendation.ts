import { type Recommendation, strictNumber, textOrNull } from "../../../shared/cost-kit.ts";

/**
 * One Vantage `GET /v2/recommendations` row as the cost kit's {@link Recommendation}, or null when
 * it has no token.
 *
 * The gateway indexes these by `id` and deletes any stored recommendation whose id is missing from
 * the active set, so `id` is Vantage's own `token`, verbatim. Every field the gateway's index item
 * reads has a home here: `type` and `category` stay apart, `created_at` is kept as written (the
 * gateway parses it), and the currency is kept even when the saving is missing. Vantage states
 * `potential_savings` as a monthly figure, so `saving.period` is `month`.
 *
 * Shape from Vantage's published OpenAPI file (R8 in the test fixtures); UNVERIFIED against a live
 * account.
 */
export function vantageRecommendation(raw: unknown): Recommendation | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const row = raw as Record<string, unknown>;
  const id = textOrNull(row["token"]);
  if (id === null) {
    return null;
  }
  const resources = row["resources_affected_count"];
  return {
    id,
    provider: textOrNull(row["provider"]),
    accountId: textOrNull(row["provider_account_id"]),
    service: textOrNull(row["service"]),
    resource: null,
    description: textOrNull(row["description"]),
    type: textOrNull(row["type"]),
    category: textOrNull(row["category"]),
    saving: {
      amount: strictNumber(row["potential_savings"]),
      period: "month",
      currency: textOrNull(row["currency_code"]),
    },
    resourcesAffected:
      typeof resources === "number" && Number.isFinite(resources) ? resources : null,
    createdAt: textOrNull(row["created_at"]),
    documentationUrl: textOrNull(row["documentation_url"]),
    status: textOrNull(row["status"]),
  };
}
