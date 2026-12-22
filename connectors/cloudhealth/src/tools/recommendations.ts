import { z } from "zod";
import { hasControlChar } from "../../../../shared/control-chars.ts";
import { finiteNumber, textOrNull } from "../../../../shared/cost-kit.ts";
import { at, mapList } from "../../../../shared/json-reply.ts";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import type { CloudhealthClient } from "../client.ts";
import { nodesOf } from "../node.ts";
import {
  ASSET_TYPES,
  ASSETS,
  cloudhealthRecommendation,
  DURATIONS,
  recommendationQuery,
} from "../recommendation.ts";
import type { ReadRegistrar } from "./registrars.ts";

const FIELD = "rightsizingRecommendations";
const DEFAULT_LIMIT = 50;

/** The next page's cursor. A page that says there is more but not where is an error. */
function nextCursor(data: unknown): string | null {
  const more = at(data, [FIELD, "pageInfo", "hasNextPage"]);
  if (more === false) return null;
  const cursor = textOrNull(at(data, [FIELD, "pageInfo", "endCursor"]));
  if (more !== true || cursor === null) {
    throw new Error("CloudHealth's recommendations do not say whether there is a next page");
  }
  return cursor;
}

export function registerRecommendationTools(reg: ReadRegistrar, client: CloudhealthClient): void {
  reg(
    "cloudhealth_recommendation_list",
    "List CloudHealth's rightsizing recommendations for one `assetType` (`AWS_EC2`, `AWS_RDS`, `AWS_EBS`, `AWS_S3` or `AZURE_VM`), in CloudHealth's order by saving, largest first (GraphQL `rightsizingRecommendations`, the system efficiency target), as the shared recommendation with `resourceName`, `accountName`, `current` and `recommended` (instance type, storage class, or volume type with its size, IOPS and throughput), `currentMonthlyPrice`, `projectedMonthlyPrice`, `savingBasis` and `metrics`. `saving` is per month, without a currency; `savingBasis` says whether it compares list prices (discounts and reservations not counted, so the real saving can be much smaller) or, for S3, actual cost. `type` is `resize`, `storage class` or `terminate`; `status` is how the resource is used against the target. `evaluationDuration` is the usage it is judged by: `LAST_7_DAYS` (default), `LAST_30_DAYS`, `LAST_60_DAYS` or `PREV_MONTH` for EC2 and RDS; `LAST_7_DAYS` (default), `LAST_14_DAYS` or `LAST_30_DAYS` for EBS and Azure VMs; always `LAST_4_WEEKS` for S3. `limit` is 1 to 100, default 50; pass `nextCursor` back as `cursor` with the same arguments. Returns `{ items, nextCursor, skipped, totalCount }`.",
    z.object({
      assetType: z.enum(ASSET_TYPES),
      evaluationDuration: z.enum(DURATIONS).optional(),
      limit: z.number().int().min(1).max(100).optional(),
      cursor: z
        .string()
        .min(1)
        .max(1024)
        .refine((s) => !hasControlChar(s), { message: "the nextCursor of a previous page" })
        .optional(),
    }),
    async (p) => {
      const asset = ASSETS[p.assetType];
      const evaluationDuration = p.evaluationDuration ?? asset.durations[0];
      if (!asset.durations.includes(evaluationDuration)) {
        throw new Error(`${p.assetType} takes evaluationDuration ${asset.durations.join(", ")}`);
      }
      const data = await client.query(recommendationQuery(asset), {
        requestInput: {
          assetType: p.assetType,
          efficiencyTarget: `crn:0:rightsizing/${p.assetType}_EfficiencyTarget:${asset.target}`,
          evaluationDuration,
          returnAllInstances: false,
        },
        first: p.limit ?? DEFAULT_LIMIT,
        after: p.cursor,
        sortRules: [{ field: "projectedMonthlySavings", direction: "DESC" }],
      });
      const { items, skipped } = mapList(nodesOf(data, FIELD), (raw) =>
        cloudhealthRecommendation(raw, asset),
      );
      return jsonResult({
        items,
        nextCursor: nextCursor(data),
        skipped,
        totalCount: finiteNumber(at(data, [FIELD, "totalCount"])),
      });
    },
  );
}
