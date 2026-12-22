/** Cost Optimization Hub recommendations. */
import { z } from "zod";
import { awsCliArg } from "../../../../shared/cli-json-kit.ts";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import { cliPage } from "../cost-explorer.ts";
import { cohRecommendation } from "../cost-hub.ts";
import {
  type AwsCostToolDeps,
  accountIdArg,
  COH_PAGING,
  COST_REGION,
  limit,
  pageArgs,
  withScratchJson,
} from "./cli.ts";

/** The action types Cost Optimization Hub documents. */
const COH_ACTIONS = [
  "Rightsize",
  "Stop",
  "Upgrade",
  "PurchaseSavingsPlans",
  "PurchaseReservedInstances",
  "MigrateToGraviton",
  "Delete",
  "ScaleIn",
] as const;

export function registerRecommendationReads(deps: AwsCostToolDeps): void {
  const { reg } = deps;

  reg(
    "aws_cost_recommendation_list",
    "Cost Optimization Hub recommendations (list-recommendations), each in the cost kit's recommendation shape {id, provider, accountId, service, resource, description, type, category, saving: {amount, period: 'month', currency}, resourcesAffected, createdAt, documentationUrl, status}, as {items, nextCursor, skipped}. The account must have opted in to Cost Optimization Hub. Narrow by actionTypes, resourceTypes (e.g. Ec2Instance, EbsVolume, RdsDbInstance), regions and accountIds. A recommendation id is valid for about 24 hours: AWS refreshes them daily.",
    z.object({
      actionTypes: z.array(z.enum(COH_ACTIONS)).min(1).max(8).optional(),
      resourceTypes: z.array(awsCliArg.max(64)).min(1).max(25).optional(),
      regions: z.array(awsCliArg.max(32)).min(1).max(30).optional(),
      accountIds: z.array(accountIdArg).min(1).max(100).optional(),
      limit,
      cursor: awsCliArg.max(8192).optional(),
    }),
    async (p) => {
      const filter: Record<string, unknown> = {};
      if (p.actionTypes !== undefined) filter["actionTypes"] = p.actionTypes;
      if (p.resourceTypes !== undefined) filter["resourceTypes"] = p.resourceTypes;
      if (p.regions !== undefined) filter["regions"] = p.regions;
      if (p.accountIds !== undefined) filter["accountIds"] = p.accountIds;
      const files: Record<string, unknown> = Object.keys(filter).length > 0 ? { filter } : {};
      let reply: unknown;
      try {
        reply = await withScratchJson(files, (urls) =>
          deps.run([
            "cost-optimization-hub",
            "list-recommendations",
            ...COST_REGION,
            ...pageArgs(p.limit, p.cursor, COH_PAGING),
            ...(urls["filter"] === undefined ? [] : ["--filter", urls["filter"]]),
          ]),
        );
      } catch (e) {
        if (e instanceof Error && /opt(?:ed)?[- ]?in|enrol/i.test(e.message)) {
          throw new Error(
            "Cost Optimization Hub is not enabled for this account: opt in first (aws cost-optimization-hub update-enrollment-status --status Active)",
            { cause: e },
          );
        }
        throw e;
      }
      return jsonResult(
        cliPage(
          reply,
          "items",
          cohRecommendation,
          "cost-optimization-hub list-recommendations",
          COH_PAGING.tokenKey,
        ),
      );
    },
  );
}
