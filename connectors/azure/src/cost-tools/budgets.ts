/** Cost Management budgets at an ARM scope: the reads, and the create, update and delete writes. */
import { z } from "zod";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import { ArmError } from "../arm.ts";
import {
  actionGroupId,
  armScope,
  budgetName,
  encodedPath,
  firstOfMonth,
  isoDay,
} from "../arm-paths.ts";
import {
  BUDGET_API_VERSION,
  type BudgetChange,
  budgetPage,
  budgetRefusal,
  createBudgetBody,
  toBudget,
  updatedBudgetBody,
} from "../budgets.ts";
import { type AzureCostContext, armFailure, armOrExplain, armOrNotFound, cursor } from "./calls.ts";

const TIME_GRAINS = ["Monthly", "Quarterly", "Annually"] as const;
const budgetAmount = z.number().positive().max(1e12);
const budgetAlert = z.object({
  threshold: z.number().min(0).max(1000),
  thresholdType: z.enum(["Actual", "Forecasted"]).optional(),
  operator: z.enum(["GreaterThan", "GreaterThanOrEqualTo"]).optional(),
  contactEmails: z.array(z.email().max(254)).max(50).optional(),
  contactGroups: z.array(actionGroupId).max(5).optional(),
});

const budgetPath = (scope: string, ...rest: string[]) =>
  encodedPath(scope, "providers", "Microsoft.Consumption", "budgets", ...rest);

export function registerBudgetReads({ reg, arm }: AzureCostContext): void {
  reg(
    "azure_budget_list",
    "The budgets at an ARM scope (a subscription, resource group, billing account or management group), each {name, type, period, limit, unit, currency, actualSpend, forecastedSpend, startDate, endDate}, as {items, nextCursor, skipped}. A value that cannot be read is null, never guessed. Pass nextCursor back for the next page.",
    z.object({ scope: armScope, cursor: cursor.optional() }),
    async (p) => {
      const query: Record<string, string> = { "api-version": BUDGET_API_VERSION };
      if (p.cursor !== undefined) query["$skiptoken"] = p.cursor;
      const reply = await armOrExplain(() => arm("GET", budgetPath(p.scope), query));
      return jsonResult(budgetPage(reply.body));
    },
  );

  reg(
    "azure_budget_get",
    "One budget at an ARM scope, by name: {name, type, period, limit, unit, currency, actualSpend, forecastedSpend, startDate, endDate}. The before-state of azure_budget_update and azure_budget_delete.",
    z.object({ scope: armScope, name: budgetName }),
    async (p) => {
      const reply = await armOrNotFound(
        () => arm("GET", budgetPath(p.scope, p.name), { "api-version": BUDGET_API_VERSION }),
        `no budget ${p.name} in ${p.scope}`,
      );
      const budget = toBudget(reply.body);
      if (budget === null) throw new Error(`Azure returned no readable budget for ${p.name}`);
      return jsonResult(budget);
    },
  );
}

export function registerBudgetWrites({ registerWriteTool, arm }: AzureCostContext): void {
  /** The budget's raw ARM record, or "not found" in the caller's words. */
  async function readBudget(scope: string, name: string): Promise<Record<string, unknown>> {
    const reply = await armOrNotFound(
      () => arm("GET", budgetPath(scope, name), { "api-version": BUDGET_API_VERSION }),
      `no budget ${name} in ${scope}`,
    );
    const body = reply.body;
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      throw new Error(`Azure returned no readable budget for ${name}`);
    }
    return body as Record<string, unknown>;
  }

  /** A budget is named within its scope: one service principal reaches many subscriptions. */
  const budgetScope = (p: { scope: string; name: string }) => ({
    kind: "budget",
    value: `${p.scope}/${p.name}`,
  });
  const refuse = (c: BudgetChange, kind: "create" | "update"): void => {
    const why = budgetRefusal(c, kind);
    if (why !== undefined) throw new Error(why);
  };

  registerWriteTool(
    "azure_budget_create",
    {
      mutates: "azure.budget.create",
      recoverable: true,
      scopeTargetOf: budgetScope,
      refuseBefore: (p) => budgetRefusal(p, "create"),
    },
    "Create an Azure Cost budget at an ARM scope: a limit of amount (in the billing currency) per timeGrain (Monthly, Quarterly or Annually; default Monthly) from startDate (the first of a month, YYYY-MM-01) to endDate (default ten years on), with 1-5 alerts, each a percentage threshold (0-1000) of Actual or Forecasted spend sent to up to 50 emails or up to 5 action groups (action groups only at a subscription or resource group scope). A name already taken at that scope is refused (use azure_budget_update). Returns {ok, scope, name}. Undone by azure_budget_delete.",
    z.object({
      scope: armScope,
      name: budgetName,
      amount: budgetAmount,
      timeGrain: z.enum(TIME_GRAINS).default("Monthly"),
      startDate: firstOfMonth,
      endDate: isoDay.optional(),
      alerts: z.array(budgetAlert).min(1).max(5),
    }),
    async (p) => {
      refuse(p, "create");
      // A PUT to a taken name would replace that budget, so a create looks first.
      try {
        await arm("GET", budgetPath(p.scope, p.name), { "api-version": BUDGET_API_VERSION });
        throw new Error(
          `a budget named ${p.name} already exists in ${p.scope}; use azure_budget_update`,
        );
      } catch (e) {
        if (!(e instanceof ArmError && e.status === 404)) armFailure(e);
      }
      await armOrExplain(() =>
        arm(
          "PUT",
          budgetPath(p.scope, p.name),
          { "api-version": BUDGET_API_VERSION },
          createBudgetBody(p),
        ),
      );
      return jsonResult({ ok: true, scope: p.scope, name: p.name });
    },
  );

  registerWriteTool(
    "azure_budget_update",
    {
      mutates: "azure.budget.update",
      recoverable: true,
      capturePreState: async (p) => readBudget(p.scope, p.name),
      scopeTargetOf: budgetScope,
      refuseBefore: (p) => budgetRefusal(p, "update"),
    },
    "Change an Azure budget's amount, timeGrain, endDate or alerts (the alerts given replace all of its alerts). The budget is read, the change merged into what it has, and written back with the eTag read, so a budget changed by someone else in between is refused, not overwritten. Returns {ok, scope, name}.",
    z.object({
      scope: armScope,
      name: budgetName,
      amount: budgetAmount.optional(),
      timeGrain: z.enum(TIME_GRAINS).optional(),
      endDate: isoDay.optional(),
      alerts: z.array(budgetAlert).min(1).max(5).optional(),
    }),
    async (p) => {
      refuse(p, "update");
      const current = await readBudget(p.scope, p.name);
      try {
        await arm(
          "PUT",
          budgetPath(p.scope, p.name),
          { "api-version": BUDGET_API_VERSION },
          updatedBudgetBody(current, p),
        );
      } catch (e) {
        if (e instanceof ArmError && e.status === 412) {
          throw new Error(`the budget ${p.name} changed since it was read; read it again`);
        }
        armFailure(e);
      }
      return jsonResult({ ok: true, scope: p.scope, name: p.name });
    },
  );

  registerWriteTool(
    "azure_budget_delete",
    {
      mutates: "azure.budget.delete",
      // Deleting a budget deletes its alerts too; the budget is recorded first so it can be made
      // again, but its alert history cannot.
      recoverable: false,
      capturePreState: async (p) => readBudget(p.scope, p.name),
      scopeTargetOf: budgetScope,
    },
    "Delete an Azure budget, with its alerts. Returns {ok, scope, name}.",
    z.object({ scope: armScope, name: budgetName }),
    async (p) => {
      await armOrNotFound(
        () => arm("DELETE", budgetPath(p.scope, p.name), { "api-version": BUDGET_API_VERSION }),
        `no budget ${p.name} in ${p.scope}`,
      );
      return jsonResult({ ok: true, scope: p.scope, name: p.name });
    },
  );
}
