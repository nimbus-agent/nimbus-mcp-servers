/**
 * Azure Advisor cost recommendations as the cost kit's `Recommendation`. Pure: no network.
 *
 * Reply (https://learn.microsoft.com/en-us/rest/api/advisor/recommendations/list, api-version
 * 2026-10-01): `{id, name, properties{category, impactedField, recommendationTypeId,
 * recommendationStatus, lastUpdated, shortDescription{problem}, resourceMetadata{resourceId},
 * learnMoreLink, extendedProperties}}`. The saving is read (UNVERIFIED: the reference does not list
 * it) from `extendedProperties.savingsAmount`, a monthly figure, and `savingsCurrency`, both
 * strings; a value that is not a number or a currency is null, never guessed.
 */

import {
  type CostListPage,
  currencyOrNull,
  type Recommendation,
  strictNumber,
  textOrNull,
} from "../../../shared/cost-kit.ts";
import { asObj } from "../../../shared/json-reply.ts";
import { skipTokenOf } from "./arm.ts";
import { parseRecommendationArmId } from "./arm-paths.ts";

export const ADVISOR_API_VERSION = "2026-10-01";

function subscriptionOf(id: string): string | null {
  try {
    return parseRecommendationArmId(id).subscriptionId;
  } catch {
    return null;
  }
}

/** One recommendation, or null when it has no id. */
export function toRecommendation(raw: unknown): Recommendation | null {
  const r = asObj(raw);
  const id = textOrNull(r["id"]);
  if (id === null) return null;
  const p = asObj(r["properties"]);
  const ext = asObj(p["extendedProperties"]);
  return {
    id,
    provider: "azure",
    accountId: subscriptionOf(id),
    service: textOrNull(p["impactedField"]),
    resource: textOrNull(asObj(p["resourceMetadata"])["resourceId"]),
    description: textOrNull(asObj(p["shortDescription"])["problem"]),
    type: textOrNull(p["recommendationTypeId"]),
    category: textOrNull(p["category"]),
    saving: {
      amount: strictNumber(ext["savingsAmount"]),
      period: "month",
      currency: currencyOrNull(ext["savingsCurrency"]),
    },
    resourcesAffected: null,
    createdAt: textOrNull(p["lastUpdated"]),
    documentationUrl: textOrNull(p["learnMoreLink"]),
    status: textOrNull(p["recommendationStatus"]),
  };
}

/** One page of recommendations. A null reply is an empty page. */
export function recommendationPage(reply: unknown): CostListPage<Recommendation> {
  const r = asObj(reply);
  const value = Array.isArray(r["value"]) ? r["value"] : [];
  const items: Recommendation[] = [];
  let skipped = 0;
  for (const raw of value) {
    const rec = toRecommendation(raw);
    if (rec === null) skipped += 1;
    else items.push(rec);
  }
  return { items, nextCursor: skipTokenOf(r["nextLink"]), skipped };
}
