/** The Vantage recommendation reads: the paged list and the substring search. */

import { cursorListInputSchema } from "../../../../shared/cursor-list-tool.ts";
import { optionalEnv } from "../../../../shared/env-json-api.ts";
import { matchesResult, searchToolInputSchema } from "../../../../shared/mcp-search-tool.ts";
import { vantageRecommendation } from "../recommendation.ts";
import { filterVantageRecommendations } from "../search-filter.ts";
import { mappedPageResult, pageFromCursor } from "./pages.ts";
import type { ReadRegistrar } from "./registrars.ts";
import type { VantageGet } from "./rest.ts";

/** The documented maximum page size of GET /recommendations. */
const RECOMMENDATIONS_PAGE_LIMIT = 1000;

/** The recommendations query: active only, in this workspace when VANTAGE_WORKSPACE_TOKEN is set. */
const recommendationQuery = (limit: number, page?: number): string => {
  const search = new URLSearchParams({ status: "active", limit: String(limit) });
  const workspaceToken = optionalEnv("VANTAGE_WORKSPACE_TOKEN", "");
  if (workspaceToken !== "") {
    search.set("workspace_token", workspaceToken);
  }
  if (page !== undefined) {
    search.set("page", String(page));
  }
  return search.toString();
};

export function registerRecommendationList(reg: ReadRegistrar, get: VantageGet): void {
  reg(
    "vantage_recommendation_list",
    "List Vantage's ACTIVE cost-saving recommendations (`GET /recommendations?status=active`), one page per call. Returns `{ items, nextCursor, skipped }`: pass `nextCursor` back as `cursor` for the next page; it is null on the last page. Each item is the shared recommendation `{ id, provider, accountId, service, resource, description, type, category, saving: { amount, period, currency }, resourcesAffected, createdAt, documentationUrl, status }`, where `id` is Vantage's token and `saving` is a monthly figure (`period` is `month`) in the workspace's currency. `skipped` counts recommendations with no token.",
    cursorListInputSchema(RECOMMENDATIONS_PAGE_LIMIT),
    async (p) => {
      const page = pageFromCursor(p.cursor);
      const query = recommendationQuery(p.limit ?? RECOMMENDATIONS_PAGE_LIMIT, page);
      return mappedPageResult(
        await get(`/recommendations?${query}`),
        "recommendations",
        page,
        vantageRecommendation,
      );
    },
  );
}

export function registerRecommendationSearch(reg: ReadRegistrar, get: VantageGet): void {
  reg(
    "vantage_search",
    "Substring search across Vantage's first 1000 active recommendations. Matches the query against description, type, service, provider and category (case-insensitive). Returns a `{ matches: [...] }` envelope of shared recommendations, shaped as in `vantage_recommendation_list`.",
    searchToolInputSchema(200),
    async (p) => {
      const root = await get(`/recommendations?${recommendationQuery(RECOMMENDATIONS_PAGE_LIMIT)}`);
      const rows =
        root !== null && typeof root === "object"
          ? (root as Record<string, unknown>)["recommendations"]
          : undefined;
      const recommendations = (Array.isArray(rows) ? rows : []).flatMap((raw) => {
        const rec = vantageRecommendation(raw);
        return rec === null ? [] : [rec];
      });
      return matchesResult(recommendations, filterVantageRecommendations, p);
    },
  );
}
