/** Spend from Cost Explorer, as cost rows. */
import { z } from "zod";
import { awsCliArg } from "../../../../shared/cli-json-kit.ts";
import { cliDay, cliEndDay, costWindow } from "../../../../shared/cost-kit.ts";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import { CE_METRICS, ceCostRows } from "../cost-explorer.ts";
import { type AwsCostToolDeps, CE_CHARGE, COST_REGION, epochMs, withScratchJson } from "./cli.ts";

const groupBySchema = z.object({
  type: z.enum(["DIMENSION", "TAG", "COST_CATEGORY"]),
  key: awsCliArg.max(1024),
});

export function registerSpendReads(deps: AwsCostToolDeps): void {
  const { reg } = deps;

  reg(
    "aws_cost_list",
    `AWS spend from Cost Explorer (get-cost-and-usage) as cost rows: {items: [{date, amount, currency, groups: [{name, value}], attributes: {end, estimated, unit?}}], nextCursor, skipped}. ${CE_CHARGE} Window: sinceMs/untilMs (default the last 30 days, at most 400; AWS keeps the current month plus 13). groupBy: up to 2 of {type: DIMENSION|TAG|COST_CATEGORY, key}; a group is named by the dimension key, 'tag:<key>' or 'cost_category:<key>', and an untagged value is null. services narrows to those Cost Explorer service names. A usage metric has no currency; its unit is attributes.unit. A row whose amount is not a number is skipped and counted.`,
    z.object({
      sinceMs: epochMs.optional(),
      untilMs: epochMs.optional(),
      granularity: z.enum(["DAILY", "MONTHLY"]).default("DAILY"),
      metric: z.enum(CE_METRICS).default("UnblendedCost"),
      groupBy: z.array(groupBySchema).max(2).optional(),
      services: z.array(awsCliArg.max(1024)).min(1).max(10).optional(),
      cursor: awsCliArg.max(8192).optional(),
    }),
    async (p) => {
      const window = costWindow(p.sinceMs, p.untilMs, deps.now(), {
        defaultDays: 30,
        maxDays: 400,
      });
      const groupBy = p.groupBy ?? [];
      const files: Record<string, unknown> = {};
      if (groupBy.length > 0) files["groupBy"] = groupBy.map((g) => ({ Type: g.type, Key: g.key }));
      if (p.services !== undefined) {
        files["filter"] = {
          Dimensions: { Key: "SERVICE", Values: p.services, MatchOptions: ["EQUALS"] },
        };
      }
      const reply = await withScratchJson(files, (urls) =>
        deps.run([
          "ce",
          "get-cost-and-usage",
          ...COST_REGION,
          "--time-period",
          `Start=${cliDay(window.startMs ?? 0)},End=${cliEndDay(window.endMs)}`,
          "--granularity",
          p.granularity,
          "--metrics",
          p.metric,
          ...(urls["groupBy"] === undefined ? [] : ["--group-by", urls["groupBy"]]),
          ...(urls["filter"] === undefined ? [] : ["--filter", urls["filter"]]),
          ...(p.cursor === undefined ? [] : ["--next-page-token", p.cursor]),
        ]),
      );
      return jsonResult(ceCostRows(reply, p.metric, groupBy));
    },
  );
}
