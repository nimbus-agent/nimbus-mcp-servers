import { z } from "zod";
import { type CostGroup, finiteNumber, utcDay } from "../../../../shared/cost-kit.ts";
import { at, listOrEmpty, mapList } from "../../../../shared/json-reply.ts";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import type { FlexeraClient } from "../client.ts";
import { listIn, orgCurrency, queriedCenters } from "../org.ts";
import {
  billingCenterIdsArg,
  DEFAULT_METRIC,
  dayWindow,
  dimensionId,
  dimensionsArg,
  epochMsArg,
  filtersArg,
  flexeraFilter,
  groupsOf,
  METRICS,
} from "../query.ts";
import type { ReadRegistrar } from "./registrars.ts";

const DAY_MS = 86_400_000;
const DEFAULT_LIMIT = 50;
/** Flexera's own defaults. */
const DEFAULT_WINDOW_SIZE = 10;
const DEFAULT_DEVIATIONS = 2;

interface Anomaly {
  readonly date: string;
  readonly amount: number;
  readonly currency: string | null;
  readonly movingAverage: number | null;
  readonly upperLimit: number | null;
  readonly lowerLimit: number | null;
  /** The amount less the moving average: below 0, spend fell. */
  readonly difference: number | null;
  readonly groups: readonly CostGroup[];
}

/** One anomalous day, or null when its date or amount cannot be read. */
function anomalyOf(
  raw: unknown,
  currency: string | null,
  groups: readonly CostGroup[],
): Anomaly | null {
  const date = utcDay(at(raw, ["date"]));
  const amount = finiteNumber(at(raw, ["value"]));
  if (date === null || amount === null) return null;
  const annotation = (key: string) => finiteNumber(at(raw, ["annotations", key]));
  const movingAverage = annotation("movingAverage");
  return {
    date,
    amount,
    currency,
    movingAverage,
    upperLimit: annotation("upperLimit"),
    lowerLimit: annotation("lowerLimit"),
    difference: movingAverage === null ? null : amount - movingAverage,
    groups,
  };
}

export function registerAnomalyTools(
  reg: ReadRegistrar,
  client: FlexeraClient,
  now: () => number,
): void {
  reg(
    "flexera_cost_anomaly_list",
    'List the days on which spend left its usual range, from Flexera\'s anomaly report (`POST anomalies/report`, Bollinger bands over daily cost), furthest from the moving average first: `{ items: [{ date, amount, currency, movingAverage, upperLimit, lowerLimit, difference, groups }], itemsLeftOut, skipped, metric, from, to }`. `difference` is the amount less the moving average, so below 0 spend fell. The report is computed for this call and stored nowhere. Each combination of the `groupBy` dimensions (up to 4 ids from `flexera_cost_dimension_list`, e.g. `["vendor", "service"]`) is judged by itself; without it, the total is. `filters`, `metric` and `billingCenterIds` are as in `flexera_cost_list`. `windowSize` is the days the average covers (2 to 30, default 10) and `standardDeviations` how far from it is unusual (0.5 to 10, default 2). `sinceMs` and `untilMs` are epoch milliseconds, at most 31 days; by default the 30 days that ended with the day before yesterday, since the last two are still being billed. `limit` is 1 to 500, default 50. `to` is exclusive; `skipped` counts anomalous days that could not be read.',
    z.object({
      groupBy: dimensionsArg(4).optional(),
      filters: filtersArg.optional(),
      metric: z.enum(METRICS).optional(),
      billingCenterIds: billingCenterIdsArg.optional(),
      windowSize: z.number().int().min(2).max(30).optional(),
      standardDeviations: z.number().min(0.5).max(10).optional(),
      sinceMs: epochMsArg.optional(),
      untilMs: epochMsArg.optional(),
      limit: z.number().int().min(1).max(500).optional(),
    }),
    async (p) => {
      const nowMs = now();
      const untilMs = p.untilMs ?? (Math.floor(nowMs / DAY_MS) - 1) * DAY_MS;
      const { from, to } = dayWindow(p.sinceMs, untilMs, nowMs);
      const metric = p.metric ?? DEFAULT_METRIC;
      const dimensions = (p.groupBy ?? []).map(dimensionId);
      const filter = flexeraFilter(p.filters);
      const centers = await queriedCenters(client, p.billingCenterIds);
      const [{ data }, currency] = await Promise.all([
        client.read({
          service: "bill-analysis",
          path: "/anomalies/report",
          body: {
            billingCenterIds: centers,
            dimensions,
            metric,
            granularity: "day",
            startAt: from,
            endAt: to,
            windowSize: p.windowSize ?? DEFAULT_WINDOW_SIZE,
            standardDeviations: p.standardDeviations ?? DEFAULT_DEVIATIONS,
            ...(filter === undefined ? {} : { filter }),
          },
        }),
        orgCurrency(client),
      ]);
      const series = listIn(data, ["values"], "anomalies").map((entry) => {
        const groups = groupsOf(at(entry, ["timeSeries", "dimensions"]), dimensions);
        const points = listOrEmpty(at(entry, ["timeSeries", "data"]));
        return mapList(
          points.filter((point) => at(point, ["anomalous"]) === true),
          (point) => anomalyOf(point, currency, groups),
        );
      });
      const items = series.flatMap((s) => s.items);
      const skipped = series.reduce((sum, s) => sum + s.skipped, 0);
      const size = (a: Anomaly) => (a.difference === null ? -1 : Math.abs(a.difference));
      items.sort((a, b) => size(b) - size(a));
      const limit = p.limit ?? DEFAULT_LIMIT;
      return jsonResult({
        items: items.slice(0, limit),
        itemsLeftOut: Math.max(0, items.length - limit),
        skipped,
        metric,
        from,
        to,
      });
    },
  );
}
