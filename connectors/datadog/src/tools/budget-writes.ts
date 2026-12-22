import { z } from "zod";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import {
  BUDGET_PATH,
  budgetPreState,
  type DatadogBudget,
  datadogBudget,
  forecastPreState,
  readBudget,
} from "../budget.ts";
import {
  type BudgetBody,
  createBody,
  createRefusal,
  updateBody,
  updateRefusal,
  validationBody,
} from "../budget-body.ts";
import { at, type DatadogClient, datadogSite, idArg, metricArg, strings } from "../client.ts";
import { filtersArg, groupByArg, tagKeyArg, tagValueArg } from "../query.ts";
import type { WriteRegistrar } from "./registrars.ts";

const nameArg = z.string().trim().min(1).max(255);

const entriesArg = z
  .array(
    z.object({
      month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "a month as YYYY-MM"),
      // Whole only: the sealed consent request a 2026-07-28 client answers cannot carry a fraction.
      amount: z.number().int("a whole amount").min(1).max(1e12),
      tags: z.record(tagKeyArg, tagValueArg).optional(),
    }),
  )
  .min(1)
  .max(600);

/** Refuses the write unless Datadog says the budget is valid; nothing is changed by asking. */
async function validate(client: DatadogClient, body: BudgetBody): Promise<void> {
  const root = await client.post(`${BUDGET_PATH}/validate`, validationBody(body));
  if (at(root, ["data", "attributes", "valid"]) === true) return;
  const errors = strings(at(root, ["data", "attributes", "errors"]))
    .slice(0, 5)
    .map((e) => e.slice(0, 200));
  throw new Error(
    errors.length === 0
      ? "Datadog did not confirm the budget is valid; nothing was changed"
      : `Datadog refused the budget: ${errors.join("; ")}`,
  );
}

export function registerBudgetWrites({
  registerWriteTool,
  client,
  now,
}: {
  registerWriteTool: WriteRegistrar;
  client: DatadogClient;
  now: () => number;
}): void {
  /** Validates and sends `body`, and answers with the budget the reply names. */
  const put = async (body: BudgetBody): Promise<DatadogBudget> => {
    await validate(client, body);
    const root = await client.send("PUT", BUDGET_PATH, body);
    const budget = datadogBudget(at(root, ["data"]), at(root, ["meta"]), now());
    if (budget === null || (body.data.id !== undefined && budget.id !== body.data.id)) {
      throw new Error(
        "Datadog's reply did not confirm the budget; the change was sent, read it back before retrying",
      );
    }
    return budget;
  };
  const updating = new Map<string, Promise<unknown>>();
  /**
   * Runs `update` once the earlier updates of budget `id` are done. Each sends the whole budget it
   * read, so two at once would undo each other's change and both report success.
   */
  const inTurn = <T>(id: string, update: () => Promise<T>): Promise<T> => {
    const turn = (updating.get(id) ?? Promise.resolve()).then(update, update);
    updating.set(id, turn);
    const done = () => {
      if (updating.get(id) === turn) updating.delete(id);
    };
    turn.then(done, done);
    return turn;
  };
  const preState = async (p: { budgetId: string }) =>
    budgetPreState((await readBudget(client, p.budgetId)).raw);

  registerWriteTool(
    "datadog_budget_create",
    {
      mutates: "datadog.budget.create",
      // A delete of the new budget undoes it.
      recoverable: true,
      scopeTargetOf: () => ({ kind: "site", value: datadogSite() }),
      refuseBefore: createRefusal,
    },
    'Create a Datadog Cloud Cost budget (`PUT /api/v2/cost/budget`): monthly amounts for a slice of cloud spend. `metric` (from `datadog_cost_metric_list`), `filters` and `groupBy` say which cost it covers, as in `datadog_cost_list`, with at most 2 `groupBy` keys; they cannot be changed later here. `entries` holds 1 to 600 of `{ month: "YYYY-MM", amount, tags }`, whole amounts in the organization\'s billing currency; `tags` gives one value for each `groupBy` key, e.g. `{ "service": "ec2" }`, and is left out when there is no `groupBy`. Give an entry for every month of the budget and each tag combination. Datadog checks the budget first (`POST /api/v2/cost/budget/validate`), and nothing is written when it finds a fault. Each call makes a new budget, so do not repeat one that may have worked: look in `datadog_budget_list` first. Alerts on a budget are Datadog monitors and are not set here. Needs the permission `ccm_budget_write`. Returns `{ ok, budget }`, shaped as in `datadog_budget_get`.',
    z.object({
      name: nameArg,
      metric: metricArg,
      filters: filtersArg.optional(),
      groupBy: groupByArg(2).optional(),
      entries: entriesArg,
    }),
    async (p) => {
      const refusal = createRefusal(p);
      if (refusal !== undefined) throw new Error(refusal);
      return jsonResult({ ok: true, budget: await put(createBody(p)) });
    },
  );

  registerWriteTool(
    "datadog_budget_update",
    {
      mutates: "datadog.budget.update",
      // The budget is recorded before the write, as Datadog wrote it.
      recoverable: false,
      capturePreState: preState,
      scopeTargetOf: (p) => ({ kind: "budget", value: p.budgetId }),
      refuseBefore: updateRefusal,
    },
    "Change a Datadog Cloud Cost budget by its `budgetId`: its `name`, or `entries` shaped as in `datadog_budget_create`; give at least one. The budget is read first and written back whole (`PUT /api/v2/cost/budget`): an entry with the same month and tags as a stored one replaces its amount, any other is added, and every other entry stays as it is. An entry cannot be removed here, and the metric, filters and grouping cannot be changed. Each entry's tag keys must be the ones the budget uses. Datadog checks the budget first, and nothing is written when it finds a fault. Datadog offers no version check: a change someone else makes between the read and the write is overwritten. Needs the permissions `cloud_cost_management_read` and `ccm_budget_write`. Returns `{ ok, budget }`, shaped as in `datadog_budget_get`.",
    z.object({
      budgetId: idArg,
      name: nameArg.optional(),
      entries: entriesArg.optional(),
    }),
    async (p) => {
      const refusal = updateRefusal(p);
      if (refusal !== undefined) throw new Error(refusal);
      const budget = await inTurn(p.budgetId, async () => {
        const { raw } = await readBudget(client, p.budgetId);
        return put(updateBody(raw, p));
      });
      return jsonResult({ ok: true, budget });
    },
  );

  registerWriteTool(
    "datadog_budget_delete",
    {
      mutates: "datadog.budget.delete",
      // Datadog offers no way to restore a deleted budget; it can only be made again, under a new id.
      recoverable: false,
      capturePreState: async (p) => ({
        ...(await preState(p)),
        customForecast: await forecastPreState(client, p.budgetId),
      }),
      scopeTargetOf: (p) => ({ kind: "budget", value: p.budgetId }),
    },
    "Delete a Datadog Cloud Cost budget by its `budgetId` (`DELETE /api/v2/cost/budget/{budgetId}`), and with it any custom forecast set on it; Datadog cannot restore either. The budget is read first, so an unknown id is refused rather than reported deleted. Needs the permissions `cloud_cost_management_read` and `ccm_budget_write`. Returns `{ ok, budgetId }`.",
    z.object({ budgetId: idArg }),
    async (p) => {
      await readBudget(client, p.budgetId);
      await client.send("DELETE", `${BUDGET_PATH}/${encodeURIComponent(p.budgetId)}`, undefined);
      return jsonResult({ ok: true, budgetId: p.budgetId });
    },
  );
}
