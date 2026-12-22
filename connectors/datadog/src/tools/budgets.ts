import { z } from "zod";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import { datadogBudget, readBudget } from "../budget.ts";
import { type DatadogClient, idArg, mapList, requiredList } from "../client.ts";
import type { ReadRegistrar } from "./registrars.ts";

const BUDGET_SHAPE =
  "the shared budget `{ name, type, period, limit, unit, currency, actualSpend, forecastedSpend, startDate, endDate }` plus Datadog's `id`, `metricsQuery` (the cost it covers), `startMonth`, `endMonth`, `totalAmount` (over all its months), `entries` (`{ month: \"YYYY-MM\", amount, tags, actual, forecast }`, one per month and tag combination; `tags` is null when they could not be read), `entriesSkipped` (entries whose month could not be read) and `costError` (why the spend could not be read). `limit` is this UTC month's budget; `currency` is null, since Datadog names a unit and not a currency";

export function registerBudgetReads(
  reg: ReadRegistrar,
  client: DatadogClient,
  now: () => number,
): void {
  reg(
    "datadog_budget_list",
    `List Datadog Cloud Cost budgets (\`GET /api/v2/cost/budgets\`). Each item is ${BUDGET_SHAPE}. Datadog's list holds no entries and no spend, so \`limit\`, \`actualSpend\` and \`entries\` are filled only by \`datadog_budget_get\`. Needs the permission \`cloud_cost_management_read\`. Returns \`{ items, skipped }\`; \`skipped\` counts budgets with no id or name.`,
    z.object({}),
    async () => {
      const path = "/api/v2/cost/budgets";
      const root = await client.get(path);
      const nowMs = now();
      return jsonResult(
        mapList(requiredList(root, ["data"], path), (raw) => datadogBudget(raw, undefined, nowMs)),
      );
    },
  );

  reg(
    "datadog_budget_get",
    `Get one Datadog Cloud Cost budget by its \`budgetId\` (\`GET /api/v2/cost/budget/{budgetId}\`), with its entries: ${BUDGET_SHAPE}. While the budget covers this UTC month it is read a second time for this month's \`actualSpend\` and \`forecastedSpend\`; before it starts and after it ends both are null. Needs the permission \`cloud_cost_management_read\`.`,
    z.object({ budgetId: idArg }),
    async (p) => {
      const nowMs = now();
      const unreadable = new Error(`Datadog's budget ${p.budgetId} has no id or name`);
      const plain = await readBudget(client, p.budgetId);
      const budget = datadogBudget(plain.raw, plain.meta, nowMs);
      if (budget === null) throw unreadable;
      const today = new Date(nowMs);
      const month = today.toISOString().slice(0, 7);
      const { startMonth, endMonth } = budget;
      if (startMonth === null || endMonth === null || month < startMonth || month > endMonth) {
        return jsonResult(budget);
      }
      const [y, m] = [today.getUTCFullYear(), today.getUTCMonth()];
      const params = new URLSearchParams({
        actual: "true",
        forecast: "true",
        start: String(Date.UTC(y, m, 1)),
        end: String(Date.UTC(y, m + 1, 1)),
      });
      try {
        const withCosts = await readBudget(client, p.budgetId, params);
        const answer = datadogBudget(withCosts.raw, withCosts.meta, nowMs);
        if (answer === null) throw unreadable;
        return jsonResult(answer);
      } catch (err) {
        // The budget itself is already read; only its spend is missing.
        const costError = err instanceof Error ? err.message : String(err);
        return jsonResult({ ...budget, costError });
      }
    },
  );
}
