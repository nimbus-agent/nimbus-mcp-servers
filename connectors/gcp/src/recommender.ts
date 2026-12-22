/**
 * Recommender v1 cost recommendations in the cost kit's shape
 * (https://cloud.google.com/recommender/docs/reference/rest/v1/projects.locations.recommenders.recommendations).
 *
 * `primaryImpact.costProjection.cost` is the change in cost over `duration`, negative for a saving,
 * so the saving is its negation. Only a 30-day or 365-day duration maps to the kit's month or year;
 * any other leaves the amount null rather than converting between periods.
 */
import {
  type CostListPage,
  currencyOrNull,
  type Recommendation,
  textOrNull,
} from "../../../shared/cost-kit.ts";
import { moneyAmount } from "./budgets.ts";
import { parseRecommendationName } from "./gcp-paths.ts";

export const RECOMMENDATION_STATES = [
  "ACTIVE",
  "CLAIMED",
  "SUCCEEDED",
  "FAILED",
  "DISMISSED",
] as const;

const MONTH = "2592000s";
const YEAR = "31536000s";

function record(v: unknown): Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}

function nameParts(name: string): { accountId: string; recommender: string } | null {
  try {
    return parseRecommendationName(name);
  } catch {
    return null;
  }
}

/** A cost projection is negative when money is saved; a delta of 0 stays 0, never -0. */
function savingOf(delta: number | null): number | null {
  if (delta === null) return null;
  return delta === 0 ? 0 : -delta;
}

export function toRecommendation(raw: unknown): Recommendation | null {
  const r = record(raw);
  const id = textOrNull(r["name"]);
  if (id === null) return null;
  const parts = nameParts(id);
  const impact = record(r["primaryImpact"]);
  const projection = record(impact["costProjection"]);
  const cost = record(projection["cost"]);
  const duration = projection["duration"];
  const period = duration === YEAR ? "year" : "month";
  const delta = duration === MONTH || duration === YEAR ? moneyAmount(cost) : null;
  const targets = Array.isArray(r["targetResources"]) ? r["targetResources"] : [];
  return {
    id,
    provider: "gcp",
    accountId: parts?.accountId ?? null,
    service: parts?.recommender ?? null,
    resource: textOrNull(targets[0]),
    description: textOrNull(r["description"]),
    type: textOrNull(r["recommenderSubtype"]),
    category: textOrNull(impact["category"]),
    saving: {
      amount: savingOf(delta),
      period,
      currency: currencyOrNull(cost["currencyCode"]),
    },
    resourcesAffected: targets.length > 0 ? targets.length : null,
    createdAt: textOrNull(r["lastRefreshTime"]),
    documentationUrl: null,
    status: textOrNull(record(r["stateInfo"])["state"]),
  };
}

/** One page of a recommender's recommendations. A null reply is an empty page. */
export function recommendationPage(reply: unknown): CostListPage<Recommendation> {
  const r = record(reply);
  const list = Array.isArray(r["recommendations"]) ? r["recommendations"] : [];
  const items: Recommendation[] = [];
  let skipped = 0;
  for (const raw of list) {
    const rec = toRecommendation(raw);
    if (rec === null) skipped += 1;
    else items.push(rec);
  }
  return { items, nextCursor: textOrNull(r["nextPageToken"]), skipped };
}
