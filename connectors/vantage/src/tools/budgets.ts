/** The Vantage budget reads. */

import { z } from "zod";
import { cursorListInputSchema } from "../../../../shared/cursor-list-tool.ts";
import { optionalEnv } from "../../../../shared/env-json-api.ts";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import { vantageBudget } from "../budget.ts";
import { tokenArg } from "./args.ts";
import { BUDGETS_PAGE_LIMIT, mappedPageResult, pageFromCursor } from "./pages.ts";
import type { ReadRegistrar } from "./registrars.ts";
import { orNotFound, type VantageGet } from "./rest.ts";

export function registerBudgetReads(
  reg: ReadRegistrar,
  get: VantageGet,
  today: () => string,
): void {
  reg(
    "vantage_budget_list",
    "List Vantage budgets (`GET /budgets`), one page per call, in the workspace VANTAGE_WORKSPACE_TOKEN names when it is set. Returns `{ items, nextCursor, skipped }`: pass `nextCursor` back as `cursor` for the next page; it is null on the last page. Each item is the shared budget `{ name, type, period, limit, unit, currency, actualSpend, forecastedSpend, startDate, endDate }` plus Vantage's `token`, `costReportToken`, `workspaceToken`, every `periods` entry `{ startDate, endDate, amount }` and the `cadence` `{ startsAt, intervalCount, intervalUnit }`. `limit`, `startDate` and `endDate` describe the CURRENT period: the one covering today (UTC), else the next one to start, else the latest past one. `period` is the cadence as `<count> <unit>` (e.g. `1 month`). `currency` and `forecastedSpend` are always null: Vantage budgets carry neither. The list omits Vantage's performance series, so `actualSpend` is null here; `vantage_budget_get` reads it. `skipped` counts budgets with no token or name.",
    cursorListInputSchema(BUDGETS_PAGE_LIMIT),
    async (p) => {
      const page = pageFromCursor(p.cursor);
      const search = new URLSearchParams({
        limit: String(p.limit ?? BUDGETS_PAGE_LIMIT),
        page: String(page),
      });
      const workspaceToken = optionalEnv("VANTAGE_WORKSPACE_TOKEN", "");
      if (workspaceToken !== "") {
        search.set("workspace_token", workspaceToken);
      }
      const day = today();
      return mappedPageResult(await get(`/budgets?${search.toString()}`), "budgets", page, (raw) =>
        vantageBudget(raw, day),
      );
    },
  );

  reg(
    "vantage_budget_get",
    "Fetch one Vantage budget by token (`GET /budgets/{budgetToken}?include_performance=true`), shaped as in `vantage_budget_list`, with `actualSpend` read from Vantage's performance series: the actual spend on the latest day inside the current period. Throws when no such budget exists.",
    z.object({ budgetToken: tokenArg }),
    async (p) => {
      const raw = await orNotFound(
        () => get(`/budgets/${encodeURIComponent(p.budgetToken)}?include_performance=true`),
        `no Vantage budget ${p.budgetToken}`,
      );
      const budget = vantageBudget(raw, today());
      if (budget === null) {
        throw new Error(`Vantage returned no readable budget ${p.budgetToken}`);
      }
      return jsonResult(budget);
    },
  );
}
