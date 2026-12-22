/** Billing Budget API budgets: the reads, and the create, update and delete writes. */
import { z } from "zod";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import {
  type BudgetChange,
  budgetPage,
  budgetPatch,
  budgetRefusal,
  CALENDAR_PERIODS,
  createBudgetBody,
  SPEND_BASES,
  toBudget,
} from "../budgets.ts";
import {
  billingAccountId,
  budgetResourceName,
  encodedName,
  isoDay,
  notificationChannel,
  projectId,
  projectNumber,
} from "../gcp-paths.ts";
import {
  cursor,
  type GcpCostContext,
  googleFailure,
  googleOrExplain,
  googleOrNotFound,
  isConflict,
} from "./calls.ts";

const budgetAmount = z.number().positive().max(1e12);
const currencyCode = z.string().regex(/^[A-Z]{3}$/, "a currency is three capital letters");
const budgetThreshold = z.object({
  percent: z.number().min(0).max(1000),
  basis: z.enum(SPEND_BASES).optional(),
});

const budgetTarget = (p: { budget: string }) => ({ kind: "budget", value: p.budget });
const refuseBudget = (c: BudgetChange, kind: "create" | "update"): void => {
  const why = budgetRefusal(c, kind);
  if (why !== undefined) throw new Error(why);
};

export function registerBudgetReads({ reg, google }: GcpCostContext): void {
  reg(
    "gcp_budget_list",
    "List a billing account's budgets (Billing Budget API), in the cost kit's budget shape plus displayName. The API reports no spend: actualSpend and forecastedSpend are always null; read spend with gcp_cost_list. projectId lists only the budgets scoped to that project. Pass nextCursor back for the next page.",
    z.object({
      billingAccountId,
      projectId: projectId.optional(),
      cursor: cursor.optional(),
    }),
    async (p) => {
      const query: Record<string, string> = { pageSize: "100" };
      if (p.cursor !== undefined) query["pageToken"] = p.cursor;
      if (p.projectId !== undefined) query["scope"] = `projects/${p.projectId}`;
      const reply = await googleOrExplain(() =>
        google("billingbudgets", "GET", `/v1/billingAccounts/${p.billingAccountId}/budgets`, query),
      );
      return jsonResult(budgetPage(reply.body));
    },
  );

  reg(
    "gcp_budget_get",
    "Read one budget by its full name (billingAccounts/<account>/budgets/<id>), in the cost kit's budget shape plus displayName. The API reports no spend: actualSpend and forecastedSpend are always null.",
    z.object({ budget: budgetResourceName }),
    async (p) => {
      const reply = await googleOrNotFound(
        () => google("billingbudgets", "GET", `/v1/${encodedName(p.budget)}`, {}),
        `no budget ${p.budget}`,
      );
      const b = toBudget(reply.body);
      if (b === null) throw new Error(`the budget ${p.budget} came back without a name`);
      return jsonResult(b);
    },
  );
}

export function registerBudgetWrites({ registerWriteTool, google }: GcpCostContext): void {
  const readBudget = async (budget: string): Promise<Record<string, unknown>> => {
    const { body } = await googleOrNotFound(
      () => google("billingbudgets", "GET", `/v1/${encodedName(budget)}`, {}),
      `no budget ${budget}`,
    );
    return typeof body === "object" && body !== null && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : {};
  };

  registerWriteTool(
    "gcp_budget_create",
    {
      mutates: "gcp.budget.create",
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "billing-account", value: p.billingAccountId }),
      refuseBefore: (p) => budgetRefusal(p, "create"),
    },
    "Create a budget on a Cloud Billing account (Billing Budget API): either a fixed amount in the account's currency, or lastPeriodAmount: true to follow last period's spend; per calendarPeriod (MONTH default, QUARTER or YEAR) or a customPeriod (startDate, optional endDate, both inclusive); optionally limited to projectNumbers (Google takes project NUMBERS here, not ids); with 1-10 thresholds, each a percent (0-1000) of CURRENT_SPEND (default) or FORECASTED_SPEND, and up to 5 Cloud Monitoring notification channels. Returns {ok, budget} with the new budget's name. Undone by gcp_budget_delete.",
    z.object({
      billingAccountId,
      displayName: z.string().min(1).max(60),
      amount: budgetAmount.optional(),
      currency: currencyCode.optional(),
      lastPeriodAmount: z.literal(true).optional(),
      calendarPeriod: z.enum(CALENDAR_PERIODS).optional(),
      customPeriod: z.object({ startDate: isoDay, endDate: isoDay.optional() }).optional(),
      projectNumbers: z.array(projectNumber).min(1).max(100).optional(),
      thresholds: z.array(budgetThreshold).min(1).max(10),
      notificationChannels: z.array(notificationChannel).max(5).optional(),
    }),
    async (p) => {
      refuseBudget(p, "create");
      const reply = await googleOrExplain(() =>
        google(
          "billingbudgets",
          "POST",
          `/v1/billingAccounts/${p.billingAccountId}/budgets`,
          {},
          createBudgetBody(p),
        ),
      );
      return jsonResult({ ok: true, budget: toBudget(reply.body)?.name ?? null });
    },
  );

  registerWriteTool(
    "gcp_budget_update",
    {
      mutates: "gcp.budget.update",
      recoverable: true,
      capturePreState: async (p) => readBudget(p.budget),
      scopeTargetOf: budgetTarget,
      refuseBefore: (p) => budgetRefusal(p, "update"),
    },
    "Change a budget's displayName, amount (with currency, or in the budget's own), thresholds (replacing all of them) or notificationChannels ([] removes them). The budget is read and only the fields given are written, with the etag read, so a budget changed by someone else in between is refused, not overwritten. Returns {ok, budget}.",
    z.object({
      budget: budgetResourceName,
      displayName: z.string().min(1).max(60).optional(),
      amount: budgetAmount.optional(),
      currency: currencyCode.optional(),
      thresholds: z.array(budgetThreshold).min(1).max(10).optional(),
      notificationChannels: z.array(notificationChannel).max(5).optional(),
    }),
    async (p) => {
      refuseBudget(p, "update");
      const { body, updateMask } = budgetPatch(await readBudget(p.budget), p);
      try {
        await google(
          "billingbudgets",
          "PATCH",
          `/v1/${encodedName(p.budget)}`,
          { updateMask },
          body,
        );
      } catch (e) {
        if (isConflict(e)) {
          throw new Error(`the budget changed since it was read; read it again (${e.message})`);
        }
        return googleFailure(e);
      }
      return jsonResult({ ok: true, budget: p.budget });
    },
  );

  registerWriteTool(
    "gcp_budget_delete",
    {
      mutates: "gcp.budget.delete",
      recoverable: false,
      capturePreState: async (p) => readBudget(p.budget),
      scopeTargetOf: budgetTarget,
    },
    "Delete a budget by its full name (billingAccounts/<account>/budgets/<id>). Its thresholds and notifications go with it; it cannot be restored, only created again. Returns {ok, budget}.",
    z.object({ budget: budgetResourceName }),
    async (p) => {
      await googleOrNotFound(
        () => google("billingbudgets", "DELETE", `/v1/${encodedName(p.budget)}`, {}),
        `no budget ${p.budget}`,
      );
      return jsonResult({ ok: true, budget: p.budget });
    },
  );
}
