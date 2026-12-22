/** Recommender cost recommendations, read side. */
import { z } from "zod";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import {
  BILLING_ACCOUNT_RECOMMENDER,
  costRecommender,
  encodedName,
  location,
  recommendationName,
  recommenderParent,
} from "../gcp-paths.ts";
import { RECOMMENDATION_STATES, recommendationPage, toRecommendation } from "../recommender.ts";
import { cursor, type GcpCostContext, googleOrExplain, googleOrNotFound } from "./calls.ts";

export function registerRecommendationReads({ reg, google }: GcpCostContext): void {
  reg(
    "gcp_cost_recommendation_list",
    "List Recommender cost recommendations for one recommender in one location, in the cost kit's recommendation shape. Listing is per recommender and location: zonal recommenders (idle VMs, idle disks) take a zone such as us-central1-a, others a region or global. parent is projects/<id>, or billingAccounts/<id> for google.cloudbilling.commitment.SpendBasedCommitmentRecommender only. states defaults to ACTIVE. Pass nextCursor back for the next page.",
    z.object({
      parent: recommenderParent,
      location,
      recommender: costRecommender,
      states: z.array(z.enum(RECOMMENDATION_STATES)).min(1).max(5).optional(),
      cursor: cursor.optional(),
    }),
    async (p) => {
      if (
        p.parent.startsWith("billingAccounts/") &&
        p.recommender !== BILLING_ACCOUNT_RECOMMENDER
      ) {
        throw new Error(
          `a billing account parent lists only ${BILLING_ACCOUNT_RECOMMENDER}; use projects/<id> for ${p.recommender}`,
        );
      }
      const states = [...new Set(p.states ?? ["ACTIVE"])];
      const query: Record<string, string> = {
        pageSize: "50",
        filter: states.map((s) => `stateInfo.state = ${s}`).join(" OR "),
      };
      if (p.cursor !== undefined) query["pageToken"] = p.cursor;
      const reply = await googleOrExplain(() =>
        google(
          "recommender",
          "GET",
          `/v1/${p.parent}/locations/${p.location}/recommenders/${p.recommender}/recommendations`,
          query,
        ),
      );
      return jsonResult(recommendationPage(reply.body));
    },
  );

  reg(
    "gcp_recommendation_get",
    "Read one cost recommendation by its full name (projects/<p>/locations/<l>/recommenders/<r>/recommendations/<id>), in the cost kit's recommendation shape.",
    z.object({ recommendation: recommendationName }),
    async (p) => {
      const reply = await googleOrNotFound(
        () => google("recommender", "GET", `/v1/${encodedName(p.recommendation)}`, {}),
        `no recommendation ${p.recommendation}`,
      );
      const rec = toRecommendation(reply.body);
      if (rec === null)
        throw new Error(`the recommendation ${p.recommendation} came back without a name`);
      return jsonResult(rec);
    },
  );
}
