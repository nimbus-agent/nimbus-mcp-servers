/** The CloudZero budget reads. */

import { z } from "zod";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import { cloudzeroBudget } from "../budget.ts";
import {
  type CloudzeroClient,
  checkedNextCursor,
  cursorArg,
  DEFAULT_LIMIT,
  idArg,
  limitArg,
  orNotFound,
  required,
  requiredList,
  withQuery,
  withTestMode,
} from "../client.ts";
import { mapList } from "./pages.ts";
import type { ReadRegistrar } from "./registrars.ts";
import { TEST_MODE_NOTE } from "./test-mode.ts";

const BUDGET_SHAPE =
  "the shared budget `{ name, type, period, limit, unit, currency, actualSpend, forecastedSpend, startDate, endDate }` plus CloudZero's `id`, `viewId`, `monthlyLimits` (`{ month: \"YYYY-MM\", amount }`, ascending), `skippedMonths` (planned entries whose key is not a month), `alerts` (`{ percent, enabled }`: at that percent of the month's limit the view's recipients are alerted), `created` and `lastUpdated` (epochs, as CloudZero writes them). `type` is the cost type and `period` the granularity (monthly); `limit` and `actualSpend` are this month's planned and actual spend, `startDate` and `endDate` this UTC month. `unit`, `currency` and `forecastedSpend` are always null: CloudZero reports amounts in the organization's billing currency without naming it";

export function registerBudgetReads(
  reg: ReadRegistrar,
  testable: CloudzeroClient,
  now: () => number,
): void {
  reg(
    "cloudzero_budget_list",
    `List CloudZero budgets (\`GET /v2/budgets?expand=current\`). Each item is ${BUDGET_SHAPE}. \`limit\` is the page size (1 to 500, default 100); \`nextCursor\` goes back as \`cursor\` (null on the last page). Needs the key scope \`budgets:read_budgets\`. Returns \`{ items, nextCursor, skipped }\`; \`skipped\` counts budgets with no id or name.${TEST_MODE_NOTE}`,
    z.object({ limit: limitArg, cursor: cursorArg.optional() }),
    async (p) => {
      const params = new URLSearchParams({
        expand: "current",
        limit: String(p.limit ?? DEFAULT_LIMIT),
      });
      if (p.cursor !== undefined) params.set("cursor", p.cursor);
      const endpoint = "/v2/budgets";
      const root = await testable.get(withQuery(endpoint, params));
      const nowMs = now();
      const page = mapList(requiredList(root, "budgets", endpoint), (raw) =>
        cloudzeroBudget(raw, nowMs),
      );
      return jsonResult(withTestMode({ ...page, nextCursor: checkedNextCursor(root) }));
    },
  );

  reg(
    "cloudzero_budget_get",
    `Get one CloudZero budget by its \`budgetId\` (\`GET /v2/budgets/{budgetId}?expand=current\`): ${BUDGET_SHAPE}. Needs the key scope \`budgets:read_budget\`.${TEST_MODE_NOTE}`,
    z.object({ budgetId: idArg }),
    async (p) => {
      const root = await orNotFound(
        () => testable.get(`/v2/budgets/${encodeURIComponent(p.budgetId)}?expand=current`),
        `no CloudZero budget ${p.budgetId}`,
      );
      const budget = cloudzeroBudget(required(root, "budget", "/v2/budgets/{budgetId}"), now());
      if (budget === null) throw new Error(`CloudZero's budget ${p.budgetId} has no id or name`);
      return jsonResult(withTestMode(budget));
    },
  );
}
