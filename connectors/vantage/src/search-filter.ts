import { fieldsFromKeys, makeQueryFilter } from "../../../shared/search-filter.ts";

/**
 * Substring search over a shared recommendation's (`shared/cost-kit.ts`) description, type,
 * service, provider and category: the same field names Vantage's raw rows use.
 */
export const filterVantageRecommendations = makeQueryFilter(
  fieldsFromKeys(["description", "type", "service", "provider", "category"]),
);
