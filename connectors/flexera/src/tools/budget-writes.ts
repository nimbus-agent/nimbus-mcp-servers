import { z } from "zod";
import { hasControlChar } from "../../../../shared/control-chars.ts";
import { createTurns } from "../../../../shared/in-turn.ts";
import { at } from "../../../../shared/json-reply.ts";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import {
  budgetIdArg,
  budgetPath,
  budgetPreState,
  changedBudget,
  changeRefusal,
  MAX_SEGMENTS,
  monthArg,
  readBudget,
  type Segment,
  segmentsRefusal,
} from "../budget.ts";
import { type FlexeraClient, flexeraOrg } from "../client.ts";
import {
  DEFAULT_METRIC,
  dimensionId,
  dimensionsArg,
  filtersArg,
  flexeraFilter,
  MAX_MONTHS,
  METRICS,
  valueArg,
} from "../query.ts";
import type { WriteRegistrar } from "./registrars.ts";

const nameArg = z
  .string()
  .trim()
  .min(1)
  .max(70)
  .refine((s) => !hasControlChar(s), { message: "a name has no control characters" });
// Whole only: the sealed consent request a 2026-07-28 client answers cannot carry a fraction.
const amountArg = z.number().int("a whole amount").min(0).max(1e12);
const valuesArg = z.array(valueArg).max(10);

function createRefusal(p: {
  dimensions?: readonly string[] | undefined;
  yearMonths: readonly string[];
  segments: readonly Segment[];
}): string | undefined {
  const { yearMonths } = p;
  if (yearMonths.some((month, i) => i > 0 && month <= (yearMonths[i - 1] ?? ""))) {
    return "yearMonths must be ascending, each month once";
  }
  return segmentsRefusal(p.segments, p.dimensions ?? [], yearMonths);
}

export function registerBudgetWrites({
  registerWriteTool,
  client,
}: {
  registerWriteTool: WriteRegistrar;
  client: FlexeraClient;
}): void {
  // An update sends back all it read, so two at once would undo each other's change.
  const inTurn = createTurns();
  const preState = async (p: { budgetId: string }) =>
    budgetPreState(await readBudget(client, p.budgetId));

  registerWriteTool(
    "flexera_budget_create",
    {
      mutates: "flexera.budget.create",
      // A delete of the new budget undoes it.
      recoverable: true,
      scopeTargetOf: () => ({ kind: "org", value: flexeraOrg() }),
      refuseBefore: createRefusal,
    },
    "Create a Flexera One budget (`POST budgets`): amounts per month (`yearMonths`, `YYYY-MM`, ascending, at most 24) for each segment of spend. `dimensions` (up to 10 ids from `flexera_cost_dimension_list`) say what splits it, and each of the `segments` (at most 2000) is `{ dimensionValues, budgetAmounts, forecastAmounts }`: one value per dimension in that order, and one whole amount per month, in the currency of the organization; `forecastAmounts` is optional. For one budget over all spend, leave `dimensions` out and give one segment with `dimensionValues: []`. `filters`, as in `flexera_cost_list`, limits the spend that is compared with the budget. `metric` is the cost it is compared with, `cost_amortized_unblended_adj` by default. Each call makes a new budget, so do not repeat one that may have worked: look in `flexera_budget_list` first. Returns `{ ok, budgetId }`.",
    z.object({
      name: nameArg,
      metric: z.enum(METRICS).optional(),
      dimensions: dimensionsArg(10).optional(),
      yearMonths: z.array(monthArg).min(1).max(MAX_MONTHS),
      segments: z
        .array(
          z.object({
            dimensionValues: valuesArg,
            budgetAmounts: z.array(amountArg).min(1).max(MAX_MONTHS),
            forecastAmounts: z.array(amountArg).min(1).max(MAX_MONTHS).optional(),
          }),
        )
        .min(1)
        .max(MAX_SEGMENTS),
      filters: filtersArg.optional(),
    }),
    async (p) => {
      const refusal = createRefusal(p);
      if (refusal !== undefined) throw new Error(refusal);
      const filter = flexeraFilter(p.filters);
      const { data } = await client.write({
        service: "finops-analytics",
        method: "POST",
        path: "/budgets",
        body: {
          name: p.name,
          metric: p.metric ?? DEFAULT_METRIC,
          dimensions: (p.dimensions ?? []).map(dimensionId),
          yearMonths: p.yearMonths,
          segments: p.segments,
          ...(filter === undefined ? {} : { filter }),
        },
      });
      const id = budgetIdArg.safeParse(at(data, ["id"]));
      if (!id.success) {
        throw new Error(
          "Flexera's reply did not name the new budget; the create was sent, look in flexera_budget_list before retrying",
        );
      }
      return jsonResult({ ok: true, budgetId: id.data });
    },
  );

  registerWriteTool(
    "flexera_budget_update",
    {
      mutates: "flexera.budget.update",
      // The budget is recorded before the write, as Flexera wrote it.
      recoverable: false,
      capturePreState: preState,
      scopeTargetOf: (p) => ({ kind: "budget", value: p.budgetId }),
      refuseBefore: changeRefusal,
    },
    "Change a Flexera One budget by its `budgetId` (`PUT budgets/{id}`): its `name`, or the amounts of some months; give at least one. `amounts` holds `{ dimensionValues, month, amount }`: the values as `flexera_budget_get` shows them, one of the budget's months, and a whole amount. One for a stored segment replaces that month's amount; a new segment is added when it is given every month. Flexera replaces the whole budget, so it is read first and everything else is sent back as it was; a budget that cannot be read exactly is not changed. The months, dimensions, metric, filter and forecasts cannot be changed here, nor a segment removed. Flexera offers no version check: a change someone else makes between the read and the write can be overwritten. Returns `{ ok, budgetId }`.",
    z.object({
      budgetId: budgetIdArg,
      name: nameArg.optional(),
      amounts: z
        .array(z.object({ dimensionValues: valuesArg, month: monthArg, amount: amountArg }))
        .min(1)
        .max(MAX_SEGMENTS)
        .optional(),
    }),
    async (p) => {
      const refusal = changeRefusal(p);
      if (refusal !== undefined) throw new Error(refusal);
      await inTurn(p.budgetId, async () =>
        client.write({
          service: "finops-analytics",
          method: "PUT",
          path: budgetPath(p.budgetId),
          body: changedBudget(await readBudget(client, p.budgetId), p),
        }),
      );
      return jsonResult({ ok: true, budgetId: p.budgetId });
    },
  );

  registerWriteTool(
    "flexera_budget_delete",
    {
      mutates: "flexera.budget.delete",
      // Flexera cannot restore a deleted budget; it can only be made again, under a new id.
      recoverable: false,
      capturePreState: preState,
      scopeTargetOf: (p) => ({ kind: "budget", value: p.budgetId }),
    },
    "Delete a Flexera One budget by its `budgetId` (`DELETE budgets/{id}`); Flexera cannot restore it. The budget is read first, so an unknown id is refused. Returns `{ ok, budgetId }`.",
    z.object({ budgetId: budgetIdArg }),
    async (p) => {
      await inTurn(p.budgetId, async () => {
        await readBudget(client, p.budgetId);
        await client.write({
          service: "finops-analytics",
          method: "DELETE",
          path: budgetPath(p.budgetId),
        });
      });
      return jsonResult({ ok: true, budgetId: p.budgetId });
    },
  );
}
