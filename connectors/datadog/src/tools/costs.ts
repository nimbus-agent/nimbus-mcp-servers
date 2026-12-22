import { z } from "zod";
import { costWindow, MAX_EPOCH_MS } from "../../../../shared/cost-kit.ts";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import { type DatadogClient, metricArg } from "../client.ts";
import { COST_ENDPOINT, costRows, DAY_MS } from "../cost-row.ts";
import { dailyCostQuery, filtersArg, groupByArg } from "../query.ts";
import type { ReadRegistrar } from "./registrars.ts";

export const epochMsArg = z.number().int().min(0).max(MAX_EPOCH_MS);

const DEFAULT_GROUPS = 50;

/** Spend per day, read through the timeseries query's `cloud_cost` data source. */
export function registerCostTools(
  reg: ReadRegistrar,
  client: DatadogClient,
  now: () => number,
): void {
  reg(
    "datadog_cost_list",
    'List Datadog Cloud Cost by UTC day (`POST /api/v2/query/timeseries`, data source `cloud_cost`), as the shared cost row `{ date, amount, currency, groups, attributes }`. `metric` is a name from `datadog_cost_metric_list`, e.g. `aws.cost.amortized`; metrics are often different views of the same spend, so do not add them together. `groupBy` takes up to 4 tag keys from `datadog_cost_tag_key_list`: each row\'s `groups` follows that order as `tag:<key>`, with value null where the cost has no such tag. `filters` maps tag keys to the exact values to keep, or, with a leading `!` on the key, to leave out, e.g. `{ "service": ["ec2"], "!env": ["dev"] }`. `sinceMs` and `untilMs` are epoch milliseconds; the start is moved back to UTC midnight, the end defaults to now and the start to 7 days before the end, and a window may not exceed 92 days. The latest days are incomplete until the cloud provider\'s bill reaches Datadog. Only the `groupLimit` largest groups by absolute total are returned (1 to 500, default 50), largest first: when `groupsLeftOut` is not 0, the rows are not the whole spend, and `amountLeftOut` is what the rest add up to. `currency` is null: Datadog names the unit (`attributes.unit`, e.g. dollar), not the currency, which `datadog_cost_metric_list` reports as `dominantCurrency`. `skipped` counts points that could not be read. Needs the permissions `timeseries_query` and `cloud_cost_management_read`. Returns `{ items, nextCursor, skipped, groupsLeftOut, amountLeftOut }`; `nextCursor` is always null.',
    z.object({
      metric: metricArg,
      sinceMs: epochMsArg.optional(),
      untilMs: epochMsArg.optional(),
      groupBy: groupByArg(4).optional(),
      filters: filtersArg.optional(),
      groupLimit: z.number().int().min(1).max(500).optional(),
    }),
    async (p) => {
      const window = costWindow(p.sinceMs, p.untilMs, now(), { defaultDays: 7, maxDays: 92 });
      const startMs = window.startMs ?? window.endMs;
      const groupBy = p.groupBy ?? [];
      const root = await client.post(COST_ENDPOINT, {
        data: {
          type: "timeseries_request",
          attributes: {
            from: startMs,
            to: window.endMs,
            interval: DAY_MS,
            queries: [
              {
                data_source: "cloud_cost",
                name: "cost",
                query: dailyCostQuery(p.metric, p.filters ?? {}, groupBy),
              },
            ],
            formulas: [{ formula: "cost" }],
          },
        },
      });
      const { items, ...rest } = costRows(root, {
        groupBy,
        groupLimit: p.groupLimit ?? DEFAULT_GROUPS,
        startMs,
        endMs: window.endMs,
      });
      return jsonResult({ items, nextCursor: null, ...rest });
    },
  );
}
