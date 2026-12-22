/** The CloudZero cost reads: cost by day and the dimensions it can be grouped by. */

import { z } from "zod";
import {
  type CostListPage,
  type CostRow,
  costWindow,
  MAX_EPOCH_MS,
} from "../../../../shared/cost-kit.ts";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import {
  type CloudzeroClient,
  checkedNextCursor,
  cursorArg,
  filtersArg,
  groupDimensionArg,
  requiredList,
  withQuery,
} from "../client.ts";
import { cloudzeroCostRow } from "../cost-row.ts";
import type { ReadRegistrar } from "./registrars.ts";

const DAY_MS = 86_400_000;

/** The UTC midnight after `ms`: a default end that stays the same for the rest of the day. */
function nextUtcMidnight(ms: number): number {
  return (Math.floor(ms / DAY_MS) + 1) * DAY_MS;
}

const COST_TYPES = [
  "real_cost",
  "billed_cost",
  "discounted_cost",
  "amortized_cost",
  "discounted_amortized_cost",
  "on_demand_cost",
  "invoiced_amortized_cost",
  "usage_amount",
] as const;

const epochMsArg = z.number().int().min(0).max(MAX_EPOCH_MS);

export function registerCostTools(
  reg: ReadRegistrar,
  plain: CloudzeroClient,
  now: () => number,
): void {
  reg(
    "cloudzero_cost_list",
    "List CloudZero cost by UTC day (`GET /v2/billing/costs`, `granularity=daily`), as the shared cost row `{ date, amount, currency, groups }`. **CloudZero allows 60 calls a day** to this endpoint, shared with its AI-signals costs; a page fetched with `cursor` does not count. This tool asks for exactly one page per call and never pages on its own: `nextCursor` (null on the last page; a page holds up to 10,000 rows) goes back as `cursor`, with the same other arguments, within 24 hours (after that CloudZero answers 410 and the query must be run again). `sinceMs` and `untilMs` are epoch milliseconds; the start is moved back to UTC midnight, the end defaults to the next UTC midnight and the start to 7 days before the end, and a window may not exceed 366 days. `groupBy` takes up to 4 dimension ids from `cloudzero_dimension_list` (each row's `groups` follows that order; a `Tag:<key>` dimension is named `tag:<key>`, and a dimension a row lacks has value null). `filters` maps dimension ids to the values to keep, or, with a leading `!` on the id, to leave out. `costType` defaults to `real_cost`. `amount` is in the organization's billing currency, which CloudZero does not report, so `currency` is null. `skipped` counts rows whose day or amount could not be read. Needs the key scope `billing:read_costs`. Returns `{ items, nextCursor, skipped }`.",
    z.object({
      sinceMs: epochMsArg.optional(),
      untilMs: epochMsArg.optional(),
      groupBy: z.array(groupDimensionArg).max(4).optional(),
      filters: filtersArg.optional(),
      costType: z.enum(COST_TYPES).optional(),
      cursor: cursorArg.optional(),
    }),
    async (p) => {
      const nowMs = now();
      const window = costWindow(p.sinceMs, p.untilMs ?? nextUtcMidnight(nowMs), nowMs, {
        defaultDays: 7,
        maxDays: 366,
      });
      const groupBy = p.groupBy ?? [];
      const params = new URLSearchParams();
      params.set("start_date", new Date(window.startMs ?? window.endMs).toISOString());
      params.set("end_date", new Date(window.endMs).toISOString());
      params.set("granularity", "daily");
      params.set("cost_type", p.costType ?? "real_cost");
      for (const dimension of groupBy) params.append("group_by", dimension);
      if (p.filters !== undefined && Object.keys(p.filters).length > 0) {
        params.set("filters", JSON.stringify(p.filters));
      }
      if (p.cursor !== undefined) params.set("cursor", p.cursor);
      const endpoint = "/v2/billing/costs";
      const root = await plain.get(withQuery(endpoint, params));
      const items: CostRow[] = [];
      let skipped = 0;
      for (const raw of requiredList(root, "costs", endpoint)) {
        const row = cloudzeroCostRow(raw, groupBy);
        if (row === null) skipped++;
        else items.push(row);
      }
      const page: CostListPage<CostRow> = { items, nextCursor: checkedNextCursor(root), skipped };
      return jsonResult(page);
    },
  );

  reg(
    "cloudzero_dimension_list",
    "List the dimensions CloudZero cost can be grouped and filtered by (`GET /v2/billing/dimensions`): each `{ id, name }`, where `id` is what `cloudzero_cost_list` takes in `groupBy` and `filters` (e.g. `Service`, `Account`, `Tag:Name`, `CZ:Defined:ServiceDetail`). `includeHidden` adds the dimensions hidden in CostFormation. Needs the key scope `billing:read_dimensions`. Returns `{ items }`.",
    z.object({ includeHidden: z.boolean().optional() }),
    async (p) => {
      const params = new URLSearchParams();
      if (p.includeHidden === true) params.set("include_hidden", "true");
      const endpoint = "/v2/billing/dimensions";
      const root = await plain.get(withQuery(endpoint, params));
      return jsonResult({ items: requiredList(root, "dimensions", endpoint) });
    },
  );
}
