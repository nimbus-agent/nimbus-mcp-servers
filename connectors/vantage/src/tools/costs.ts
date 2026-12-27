/** The Vantage cost reads: cost rows by day and one cost report definition. */

import { z } from "zod";
import { costWindow, MAX_EPOCH_MS } from "../../../../shared/cost-kit.ts";
import { optionalEnv } from "../../../../shared/env-json-api.ts";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import { effectiveGroupBy, vantageCostRow } from "../cost-row.ts";
import { mappedPageResult, pageFromCursor, utcDate } from "./pages.ts";
import type { ReadRegistrar } from "./registrars.ts";
import type { VantageGet } from "./rest.ts";

/** The documented maximum page size of GET /costs and GET /recommendations. */
const COSTS_PAGE_LIMIT = 5000;

const costListSchema = z.object({
  cursor: z.string().nullable().optional(),
  limit: z.number().int().min(1).max(COSTS_PAGE_LIMIT).optional(),
  sinceMs: z.number().int().min(0).max(MAX_EPOCH_MS).optional(),
  untilMs: z.number().int().min(0).max(MAX_EPOCH_MS).optional(),
});

export function registerCostList(reg: ReadRegistrar, get: VantageGet, now: () => number): void {
  reg(
    "vantage_cost_list",
    "List Vantage costs (`GET /costs`), binned by day, one page per call. `sinceMs` / `untilMs` (epoch milliseconds; UTC dates are sent) bound the range, and `untilMs` defaults to now. Rows are grouped by VANTAGE_GROUP_BY, else by the saved cost report's groupings when VANTAGE_COST_REPORT_TOKEN is set, else by provider, service and account_id. With no cost report token the request sends `filter=()` (all costs in the workspace). Returns `{ items, nextCursor, skipped }`: pass `nextCursor` back as `cursor` for the next page; it is null on the last page. Each item is the shared cost row `{ date, amount, currency, groups, breakdown? }`: `date` is the UTC day, `amount` a number, `currency` the three-letter code or null, `groups` the row's dimensions as `{ name, value }` in grouping order (VANTAGE_GROUP_BY's or the default's first, then the rest by name; a requested `tag:<key>` the row does not carry has value null), and `breakdown` any numeric `*_cost` / `*_amount` fields. `skipped` counts the costs on the page with no readable day or amount; such a cost is never returned. At most one request per 1.2 s; the first 429 ends the call.",
    costListSchema,
    async (p) => {
      const page = pageFromCursor(p.cursor);
      const reportToken = optionalEnv("VANTAGE_COST_REPORT_TOKEN", "");
      const workspaceToken = optionalEnv("VANTAGE_WORKSPACE_TOKEN", "");
      const groupBy = effectiveGroupBy(optionalEnv("VANTAGE_GROUP_BY", ""), reportToken);
      // A saved report with no VANTAGE_GROUP_BY keeps its own groupings: none are sent.
      const groupings = groupBy.length > 0 ? groupBy.join(",") : undefined;
      // The start stays open when sinceMs is absent, so a saved report keeps its own date range.
      const window = costWindow(p.sinceMs, p.untilMs, now(), { defaultDays: null });
      const search = new URLSearchParams();
      if (reportToken !== "") {
        search.set("cost_report_token", reportToken);
      } else {
        // Vantage answers 400 ("cost_report_token, filter are missing") when neither is sent.
        // `filter=()` is an empty VQL filter, i.e. all costs in the workspace. Verified against
        // one live account whose only data was one provider; not yet seen across several providers.
        search.set("filter", "()");
      }
      if (workspaceToken !== "") {
        search.set("workspace_token", workspaceToken);
      }
      if (window.startMs !== null) {
        search.set("start_date", utcDate(window.startMs));
      }
      search.set("end_date", utcDate(window.endMs));
      search.set("date_bin", "day");
      if (groupings !== undefined) {
        search.set("groupings", groupings);
      }
      search.set("limit", String(p.limit ?? COSTS_PAGE_LIMIT));
      search.set("page", String(page));
      return mappedPageResult(await get(`/costs?${search.toString()}`), "costs", page, (raw) =>
        vantageCostRow(raw, groupBy),
      );
    },
  );
}

export function registerCostReportGet(reg: ReadRegistrar, get: VantageGet): void {
  reg(
    "vantage_cost_get",
    "Fetch one Vantage cost report definition by token (`GET /cost_reports/{id}`): its title, workspace, saved groupings, filter and date range. Returns the raw Vantage body. Throws when no such report exists.",
    z.object({ id: z.string().min(1) }),
    async (p) => jsonResult(await get(`/cost_reports/${encodeURIComponent(p.id)}`)),
  );
}
