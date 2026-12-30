/** Spend from Cost Management, as cost rows. */
import { z } from "zod";
import { cliDay, costWindow, MAX_EPOCH_MS } from "../../../../shared/cost-kit.ts";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import { armScope, encodedPath } from "../arm-paths.ts";
import {
  QUERY_API_VERSION,
  QUERY_GRANULARITIES,
  QUERY_TYPES,
  queryBody,
  queryRows,
} from "../cost-query.ts";
import { type AzureCostContext, armOrExplain, cursor } from "./calls.ts";

const DAY_MS = 86_400_000;
const QUERY_TIMEOUT_MS = 120_000;

const QUOTA =
  "Each call is one Cost Management query, which counts against the tenant's quota (12 per 10 seconds, 600 per hour); the tool never pages on its own: pass nextCursor back for the next page.";

const epochMs = z.number().int().nonnegative().max(MAX_EPOCH_MS);
/** A grouping name: a dimension (ServiceName, ResourceGroupName, ...) or a tag key. */
const groupName = z.string().regex(/^[A-Za-z0-9_.:\- ]{1,128}$/, {
  message: "a grouping name is 1-128 letters, digits, spaces or _ . : -",
});

export function registerSpendReads(context: AzureCostContext): void {
  const { reg, arm, now } = context;

  reg(
    "azure_cost_list",
    `Azure spend from Cost Management (the query API) as cost rows: {items: [{date, amount, currency, groups: [{name, value}]}], nextCursor, skipped}. ${QUOTA} scope: an ARM scope (/subscriptions/{id}, a resource group, a billing account or a management group). Window: sinceMs/untilMs (default the last 30 days, at most 365), days in UTC, the last one included. type: ActualCost (default) or AmortizedCost. granularity: Daily (default) or Monthly (dated the month's first day). groupBy: up to 2 of {type: Dimension|TagKey, name}; a group is named by the dimension, or 'tag:<key>' with an untagged value null. A row whose cost is not a number is skipped and counted; a missing currency is null.`,
    z.object({
      scope: armScope,
      sinceMs: epochMs.optional(),
      untilMs: epochMs.optional(),
      type: z.enum(QUERY_TYPES).optional(),
      granularity: z.enum(QUERY_GRANULARITIES).optional(),
      groupBy: z
        .array(z.object({ type: z.enum(["Dimension", "TagKey"]), name: groupName }))
        .max(2, { message: "groupBy takes at most 2 groupings" })
        .optional(),
      cursor: cursor.optional(),
    }),
    async (p) => {
      const window = costWindow(p.sinceMs, p.untilMs, now(), {
        defaultDays: 30,
        maxDays: 365,
      });
      const groupBy = p.groupBy ?? [];
      const body = queryBody({
        type: p.type ?? "ActualCost",
        granularity: p.granularity ?? "Daily",
        from: cliDay(window.startMs ?? window.endMs - 30 * DAY_MS),
        // Cost Management's `to` is inclusive: the day before the kit's exclusive end day, so a
        // midnight untilMs excludes its day here as it does in every other cost tool.
        to: cliDay(Math.ceil(window.endMs / DAY_MS) * DAY_MS - DAY_MS),
        groupBy,
      });
      const query: Record<string, string> = { "api-version": QUERY_API_VERSION };
      if (p.cursor !== undefined) query["$skiptoken"] = p.cursor;
      const reply = await armOrExplain(() =>
        arm(
          "POST",
          encodedPath(p.scope, "providers", "Microsoft.CostManagement", "query"),
          query,
          body,
          {
            timeoutMs: QUERY_TIMEOUT_MS,
            read: true,
          },
        ),
      );
      return jsonResult(queryRows(reply.body, groupBy));
    },
  );
}
