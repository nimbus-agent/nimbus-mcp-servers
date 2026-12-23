import { z } from "zod";
import {
  type CostGroup,
  type CostRow,
  finiteNumber,
  largestGroups,
  textOrNull,
  utcDay,
} from "../../../../shared/cost-kit.ts";
import { at, mapList } from "../../../../shared/json-reply.ts";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import type { FlexeraClient } from "../client.ts";
import { billingCenters, listIn, orgCurrency, queriedCenters } from "../org.ts";
import {
  billingCenterIdsArg,
  DEFAULT_METRIC,
  dayWindow,
  dimensionId,
  dimensionsArg,
  epochMsArg,
  filtersArg,
  flexeraFilter,
  GRANULARITIES,
  groupsOf,
  METRICS,
  monthWindow,
} from "../query.ts";
import type { ReadRegistrar } from "./registrars.ts";

const DEFAULT_GROUPS = 50;
/** What one request asks for at most: about 3,000 groups over a month of days. */
const ROW_LIMIT = 100_000;
const MAX_CENTERS = 1000;
/** Flexera's status for "accepted": it documents the same reply shape for it as for a 200. */
const ACCEPTED = 202;

/** The rows of each group, in the order Flexera gave them. */
function byGroup(rows: readonly CostRow[]): CostRow[][] {
  const groups = new Map<string, CostRow[]>();
  for (const row of rows) {
    const key = JSON.stringify(row.groups.map((group: CostGroup) => group.value));
    const list = groups.get(key);
    if (list === undefined) groups.set(key, [row]);
    else list.push(row);
  }
  return [...groups.values()];
}

/** Spend, what it can be split and measured by, and the billing centers it is allocated to. */
export function registerCostTools(
  reg: ReadRegistrar,
  client: FlexeraClient,
  now: () => number,
): void {
  reg(
    "flexera_cost_list",
    'List cloud spend from Flexera One Cloud Cost Optimization (`POST costs/aggregated`) as the shared cost row `{ date, amount, currency, groups }`. `granularity` is `day` (default: the last 30 days; at most 31 a call) or `month` (default: the last 12, the current one incomplete; at most 24; a row is dated the first of its month). `sinceMs` and `untilMs` are epoch milliseconds: every UTC day (or month) they touch is included. `groupBy` takes up to 4 dimension ids from `flexera_cost_dimension_list`, e.g. `vendor`, `vendor_account_name`, `service` or `region`; a tag dimension `tag_<key>` is shown as `tag:<key>`, and either form is taken. `filters` maps a dimension to the values to keep, or, with a leading `!`, to leave out, e.g. `{ "vendor": ["AWS"], "!service": ["Tax"] }`: any value of a key may match, and every key must. `metric` is `cost_amortized_unblended_adj` by default; `flexera_cost_metric_list` says which the organization has. `billingCenterIds` limits the spend to those billing centers and what is below them (never one together with its own ancestor); without it, everything the user may see. Only the `groupLimit` largest groups by absolute total are returned (1 to 500, default 50), largest first: when `groupsLeftOut` is not 0, the rows are not the whole spend, and `amountLeftOut` is what the rest add up to. When `rowsTruncated` is true Flexera cut its reply, and when `stillLoading` is true it had not finished preparing it: the amounts are then incomplete, so narrow the query or ask again. `currency` is the organization\'s, null when it cannot be read. Cloud providers bill late, so the last two days are usually too low. `skipped` counts rows that could not be read. Returns `{ items, nextCursor, skipped, groupsLeftOut, amountLeftOut, metric, from, to, rowsTruncated, stillLoading }`; `to` is exclusive and `nextCursor` always null.',
    z.object({
      granularity: z.enum(GRANULARITIES).optional(),
      groupBy: dimensionsArg(4).optional(),
      filters: filtersArg.optional(),
      metric: z.enum(METRICS).optional(),
      billingCenterIds: billingCenterIdsArg.optional(),
      sinceMs: epochMsArg.optional(),
      untilMs: epochMsArg.optional(),
      groupLimit: z.number().int().min(1).max(500).optional(),
    }),
    async (p) => {
      const granularity = p.granularity ?? "day";
      const window = granularity === "day" ? dayWindow : monthWindow;
      const { from, to } = window(p.sinceMs, p.untilMs, now());
      const metric = p.metric ?? DEFAULT_METRIC;
      const dimensions = (p.groupBy ?? []).map(dimensionId);
      const filter = flexeraFilter(p.filters);
      const centers = await queriedCenters(client, p.billingCenterIds);
      const [{ status, data }, currency] = await Promise.all([
        client.read({
          service: "bill-analysis",
          path: "/costs/aggregated",
          body: {
            billing_center_ids: centers,
            dimensions,
            metrics: [metric],
            granularity,
            start_at: from,
            end_at: to,
            limit: ROW_LIMIT,
            ...(filter === undefined ? {} : { filter }),
          },
        }),
        orgCurrency(client),
      ]);
      const raws = listIn(data, ["rows"], "cost rows");
      const { items: rows, skipped } = mapList(raws, (raw): CostRow | null => {
        const date = utcDay(at(raw, ["timestamp"]));
        const amount = finiteNumber(at(raw, ["metrics", metric]));
        if (date === null || amount === null) return null;
        return { date, amount, currency, groups: groupsOf(at(raw, ["dimensions"]), dimensions) };
      });
      const { items, ...leftOut } = largestGroups(byGroup(rows), p.groupLimit ?? DEFAULT_GROUPS);
      return jsonResult({
        items,
        nextCursor: null,
        skipped,
        ...leftOut,
        metric,
        from,
        to,
        rowsTruncated: at(data, ["rowsTruncated"]) === true || raws.length >= ROW_LIMIT,
        stillLoading: status === ACCEPTED,
      });
    },
  );

  /** `dimensions` and `metrics` come as the same list of things a query may name. */
  const nameable = async (key: "dimensions" | "metrics") => {
    const { status, data } = await client.read({
      service: "bill-analysis",
      path: `/costs/${key}`,
      version: "0.1",
    });
    const page = mapList(listIn(data, [key], key), (raw) => {
      const id = textOrNull(at(raw, ["id"]));
      if (id === null) return null;
      return { id, name: textOrNull(at(raw, ["name"])), type: textOrNull(at(raw, ["type"])) };
    });
    return jsonResult({ ...page, stillLoading: status === ACCEPTED });
  };

  reg(
    "flexera_cost_dimension_list",
    "List the dimensions Flexera cost can be grouped and filtered by (`GET costs/dimensions`): `{ items: [{ id, name, type }], skipped, stillLoading }`. Pass an `id` to `groupBy` or `filters`; ids starting with `rbd_` are the organization's rule-based dimensions and those with `tag_` its tags.",
    z.object({}),
    () => nameable("dimensions"),
  );

  reg(
    "flexera_cost_metric_list",
    "List the metrics this organization's Flexera cost data has (`GET costs/metrics`): `{ items: [{ id, name, type }], skipped, stillLoading }`. The cost tools take the cost metrics among them as `metric`.",
    z.object({}),
    () => nameable("metrics"),
  );

  reg(
    "flexera_billing_center_list",
    "List the Flexera billing centers this user can see (`GET billing_centers`): `{ items: [{ id, name, description, parentId, topLevel }], skipped, itemsLeftOut }`, at most 1000. `nameContains` finds by name, whatever the case. A `topLevel` one has no visible center above it; together those hold everything the user may see.",
    z.object({ nameContains: z.string().trim().min(1).max(200).optional() }),
    async (p) => {
      const { items, skipped } = await billingCenters(client);
      const wanted = (p.nameContains ?? "").toLowerCase();
      const found = items.filter((c) => (c.name ?? "").toLowerCase().includes(wanted));
      return jsonResult({
        items: found.slice(0, MAX_CENTERS),
        skipped,
        itemsLeftOut: Math.max(0, found.length - MAX_CENTERS),
      });
    },
  );
}
