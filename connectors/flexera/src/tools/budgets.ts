import { z } from "zod";
import { type CostGroup, cliDay, textOrNull } from "../../../../shared/cost-kit.ts";
import { at, mapList } from "../../../../shared/json-reply.ts";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import { asRecord } from "../../../../shared/search-filter.ts";
import {
  budgetIdArg,
  budgetPath,
  budgetSummary,
  flexeraBudget,
  monthArg,
  readBudget,
} from "../budget.ts";
import { type FlexeraClient, orNotFound } from "../client.ts";
import { listIn, orgCurrency } from "../org.ts";
import { addMonths, dimensionId, dimensionsArg, groupsOf, MAX_MONTHS } from "../query.ts";
import { MEASURES, type Measure, reportRow } from "../report.ts";
import type { ReadRegistrar } from "./registrars.ts";

const SHOWN_ROWS = 500;

const earlier = (a: string, b: string) => (a < b ? a : b);
const later = (a: string, b: string) => (a > b ? a : b);

export function registerBudgetReads(
  reg: ReadRegistrar,
  client: FlexeraClient,
  now: () => number,
): void {
  reg(
    "flexera_budget_list",
    "List Flexera One budgets (`GET budgets`): `{ items: [{ id, name, metric, dimensions, startMonth, endMonth }], skipped }`. The amounts are in `flexera_budget_get`, and spend against them in `flexera_budget_report_get`. Who made a budget is not returned.",
    z.object({}),
    async () => {
      const { data } = await client.read({ service: "finops-analytics", path: "/budgets" });
      return jsonResult(mapList(listIn(data, ["values"], "budgets"), budgetSummary));
    },
  );

  reg(
    "flexera_budget_get",
    "Get one Flexera One budget by its `budgetId` from `flexera_budget_list` (`GET budgets/{id}`), as the shared budget with `metric`, `dimensions`, `yearMonths`, `filter` and `segments`. A segment is `{ dimensionValues, budgetAmounts, forecastAmounts }`: its values follow the order of `dimensions` and its amounts that of `yearMonths`. `limit` is this UTC month's amount over all segments, null when the budget has none; `currency` is the organization's. The first 200 segments are shown, and `segmentsLeftOut` counts the rest. Spend is not part of a budget: see `flexera_budget_report_get`.",
    z.object({ budgetId: budgetIdArg }),
    async (p) => {
      const [raw, currency] = await Promise.all([
        readBudget(client, p.budgetId),
        orgCurrency(client),
      ]);
      return jsonResult(flexeraBudget(raw, currency, now()));
    },
  );

  reg(
    "flexera_budget_report_get",
    "Compare one Flexera One budget with actual spend (`GET budgets/{id}/report`), as `{ items: [{ month, budgeted, budget, forecast, spend, spendMinusForecast, groups }], totals, itemsLeftOut, skipped, currency, startMonth, endMonth, isPartial, partialReason }`. `startMonth` and `endMonth` (`YYYY-MM`, both included, at most 24 months) default to this UTC month, whose spend is not complete yet; one given alone runs to or from this month, or, an `endMonth` in the past or a `startMonth` in the future, stands alone. `groupBy` takes dimensions of the budget: name them all for a row per segment, or fewer to add segments up. `budgeted` true keeps only the spend the budget has segments for, false only the spend it does not foresee. `summarized` true gives one row per group for all the months together. An amount Flexera leaves out is null. `totals` covers every row read; only the first 500 rows are returned, and `itemsLeftOut` counts the rest. When `isPartial` is true, Flexera hid segments this user may not see.",
    z.object({
      budgetId: budgetIdArg,
      startMonth: monthArg.optional(),
      endMonth: monthArg.optional(),
      groupBy: dimensionsArg(10).optional(),
      budgeted: z.boolean().optional(),
      summarized: z.boolean().optional(),
    }),
    async (p) => {
      const thisMonth = cliDay(now()).slice(0, 7);
      const startMonth = p.startMonth ?? earlier(p.endMonth ?? thisMonth, thisMonth);
      const endMonth = p.endMonth ?? later(p.startMonth ?? thisMonth, thisMonth);
      if (endMonth < startMonth) throw new Error("endMonth may not be before startMonth");
      if (addMonths(startMonth, MAX_MONTHS) <= endMonth) {
        throw new Error(`a report may not cover more than ${String(MAX_MONTHS)} months`);
      }
      const query = new URLSearchParams({
        startAt: startMonth,
        endAt: addMonths(endMonth, 1),
        summarized: String(p.summarized ?? false),
      });
      for (const name of p.groupBy ?? []) query.append("dimensions", dimensionId(name));
      if (p.budgeted !== undefined) query.set("filter", `budgeted eq ${String(p.budgeted)}`);
      const [{ data }, currency] = await Promise.all([
        orNotFound(
          () =>
            client.read({
              service: "finops-analytics",
              path: `${budgetPath(p.budgetId)}/report?${query.toString()}`,
            }),
          `no Flexera budget ${p.budgetId}`,
        ),
        orgCurrency(client),
      ]);
      // Labelled by what Flexera answered: its documentation leaves open how it groups by default.
      const groups = (raw: unknown): CostGroup[] => {
        const dimensions = asRecord(at(raw, ["dimensions"])) ?? {};
        return groupsOf(
          dimensions,
          Object.keys(dimensions).filter((id) => id !== "budgeted"),
        );
      };
      const { items, skipped } = mapList(listIn(data, ["values"], "budget report rows"), (raw) => {
        const row = reportRow(raw);
        return row === null ? null : { ...row, groups: groups(raw) };
      });
      const total = (measure: Measure): number | null => {
        const amounts = items.map((row) => row[measure]).filter((a) => a !== null);
        return amounts.length === 0 ? null : amounts.reduce((sum, a) => sum + a, 0);
      };
      return jsonResult({
        items: items.slice(0, SHOWN_ROWS),
        totals: Object.fromEntries(MEASURES.map((measure) => [measure, total(measure)])),
        itemsLeftOut: Math.max(0, items.length - SHOWN_ROWS),
        skipped,
        currency,
        startMonth,
        endMonth,
        isPartial: at(data, ["isPartial"]) === true,
        partialReason: textOrNull(at(data, ["partialReason"])),
      });
    },
  );
}
