/** Azure Advisor cost recommendations, read side. */
import { z } from "zod";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import { ADVISOR_API_VERSION, recommendationPage, toRecommendation } from "../advisor.ts";
import { encodedPath, recommendationArmId, subscriptionId } from "../arm-paths.ts";
import { type AzureCostContext, armOrExplain, armOrNotFound, cursor } from "./calls.ts";
import { recommendationPath } from "./recommendation-records.ts";

export function registerRecommendationReads({ reg, arm }: AzureCostContext): void {
  reg(
    "azure_advisor_cost_recommendation_list",
    "Azure Advisor's cost recommendations for a subscription, each {id (the recommendation's ARM id), provider, accountId, service, resource, description, type, category, saving: {amount, period: month, currency}, createdAt, documentationUrl, status (New, Postponed, Dismissed, Completed)}, as {items, nextCursor, skipped}. top: 1-100 per page (default 50). A saving that cannot be read is null. Pass nextCursor back for the next page.",
    z.object({
      subscriptionId,
      top: z.number().int().min(1).max(100).optional(),
      cursor: cursor.optional(),
    }),
    async (p) => {
      const query: Record<string, string> = {
        "api-version": ADVISOR_API_VERSION,
        $filter: "Category eq 'Cost'",
        $top: String(p.top ?? 50),
      };
      if (p.cursor !== undefined) query["$skipToken"] = p.cursor;
      const reply = await armOrExplain(() =>
        arm(
          "GET",
          encodedPath(
            `/subscriptions/${p.subscriptionId}`,
            "providers",
            "Microsoft.Advisor",
            "recommendations",
          ),
          query,
        ),
      );
      return jsonResult(recommendationPage(reply.body));
    },
  );

  reg(
    "azure_advisor_recommendation_get",
    "One Azure Advisor recommendation by its ARM id (as azure_advisor_cost_recommendation_list returns it), in the same shape. The before-state of the postpone, dismiss and reactivate writes.",
    z.object({ id: recommendationArmId }),
    async (p) => {
      const reply = await armOrNotFound(
        () => arm("GET", recommendationPath(p.id), { "api-version": ADVISOR_API_VERSION }),
        `no Advisor recommendation ${p.id}`,
      );
      const rec = toRecommendation(reply.body);
      if (rec === null) throw new Error("Azure returned no readable recommendation");
      return jsonResult(rec);
    },
  );
}
