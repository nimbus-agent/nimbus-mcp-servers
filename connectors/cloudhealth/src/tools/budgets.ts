import { z } from "zod";
import { textOrNull } from "../../../../shared/cost-kit.ts";
import { at, mapList } from "../../../../shared/json-reply.ts";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import { BUDGET, budgetIdArg, cloudhealthBudget } from "../budget.ts";
import type { CloudhealthClient } from "../client.ts";
import { readNode } from "../node.ts";
import type { ReadRegistrar } from "./registrars.ts";

export function registerBudgetReads(
  reg: ReadRegistrar,
  client: CloudhealthClient,
  now: () => number,
): void {
  reg(
    "cloudhealth_budget_list",
    "List CloudHealth budgets (GraphQL `budgets`): `{ items: [{ id, name, cloud }], skipped }`; `skipped` counts budgets without an id or name. The amounts are in `cloudhealth_budget_get`.",
    z.object({}),
    async () => {
      const data = await client.query("query { budgets { id name cloud } }");
      const budgets = data["budgets"];
      if (!Array.isArray(budgets)) throw new Error("CloudHealth's reply has no list of budgets");
      return jsonResult(
        mapList(budgets, (raw) => {
          const id = textOrNull(at(raw, ["id"]));
          const name = textOrNull(at(raw, ["name"]));
          return id === null || name === null
            ? null
            : { id, name, cloud: textOrNull(at(raw, ["cloud"])) };
        }),
      );
    },
  );

  reg(
    "cloudhealth_budget_get",
    "Get one CloudHealth budget by its `budgetId`, the CRN from `cloudhealth_budget_list` (GraphQL `node`), as the shared budget with `cloud`, `isActive`, `useAmortization`, `useRollover`, `fiscalStart`, `fiscalEnd` and `entries` (`{ month, amount, perspectiveId, perspectiveGroupId }`). A budget covers one fiscal year; `type` is `TOTAL`, or `CATEGORIZED` when it is split by the groups of a perspective. `limit` is this UTC month's amount over all groups, null when the budget has none. CloudHealth gives neither spend nor currency for a budget, so those are null: compare it with `cloudhealth_cost_list`. A budget whose `useAmortization` is null does not show in CloudHealth's Forecasting.",
    z.object({ budgetId: budgetIdArg }),
    async (p) => {
      const budget = cloudhealthBudget(await readNode(client, BUDGET, p.budgetId), now());
      if (budget === null) throw new Error("CloudHealth's budget has no name");
      return jsonResult(budget);
    },
  );
}
