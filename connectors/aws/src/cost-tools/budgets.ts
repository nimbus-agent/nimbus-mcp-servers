/** AWS Budgets: the reads, and the create, update and delete writes. */
import { z } from "zod";
import { awsCliArg, isRecord } from "../../../../shared/cli-json-kit.ts";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import {
  awsBudget,
  BUDGET_TIME_UNITS,
  budgetDocument,
  budgetName,
  createAccountId,
  notificationsDocument,
  updatedBudgetDocument,
} from "../budgets.ts";
import { cliPage } from "../cost-explorer.ts";
import {
  type AwsCostToolDeps,
  email,
  limit,
  NEXT_TOKEN_PAGING,
  pageArgs,
  withScratchJson,
} from "./cli.ts";

/**
 * An amount of money as a budget limit takes it: positive, at most 10^12, and plain decimal digits
 * when written out (AWS's pattern `([0-9]*\.)?[0-9]+`), so 1e-9 is refused rather than sent as text.
 */
const budgetAmount = z
  .number()
  .positive()
  .max(1e12)
  .refine((n) => /^\d+(\.\d+)?$/.test(String(n)), {
    message: "not a plain amount (digits and a point)",
  });

/** The currency of a budget's limit. Required: never assumed. */
const currencyCode = z.string().regex(/^[A-Z]{3}$/, "not a three-letter currency code");

const budgetAlert = z.object({
  type: z.enum(["ACTUAL", "FORECASTED"]),
  thresholdPercent: z.number().positive().max(1000),
  emails: z.array(email).min(1).max(10),
});

/** The account the budget calls name and the read of one budget, shared by the reads and the writes. */
export interface BudgetAccess {
  readonly accountId: () => Promise<string>;
  readonly describeBudget: (name: string) => Promise<Record<string, unknown>>;
}

export function budgetAccess(deps: AwsCostToolDeps): BudgetAccess {
  const accountId = createAccountId(process.env, deps.run);

  /** One budget's raw record, or "budget not found" for a name AWS does not have. */
  async function describeBudget(name: string): Promise<Record<string, unknown>> {
    let reply: unknown;
    try {
      reply = await deps.run([
        "budgets",
        "describe-budget",
        "--account-id",
        await accountId(),
        "--budget-name",
        name,
        // Without it AWS leaves FilterExpression out, and update-budget, which replaces the whole
        // budget, would then drop the filter.
        "--show-filter-expression",
      ]);
    } catch (e) {
      if (e instanceof Error && /NotFoundException/.test(e.message)) {
        throw new Error("budget not found", { cause: e });
      }
      throw e;
    }
    const budget = isRecord(reply) ? reply["Budget"] : undefined;
    if (!isRecord(budget)) throw new Error("unexpected reply from aws budgets describe-budget");
    return budget;
  }

  return { accountId, describeBudget };
}

export function registerBudgetReads(deps: AwsCostToolDeps, access: BudgetAccess): void {
  const { reg } = deps;
  const { accountId, describeBudget } = access;

  reg(
    "aws_budget_list",
    "The account's AWS Budgets, each {name, type, period, limit, unit, currency, actualSpend, forecastedSpend, startDate, endDate}, as {items, nextCursor, skipped}. A number that cannot be read is null; a usage budget's unit is not a currency. The account is AWS_ACCOUNT_ID, else the caller's (sts get-caller-identity).",
    z.object({ limit, cursor: awsCliArg.max(8192).optional() }),
    async (p) =>
      jsonResult(
        cliPage(
          await deps.run([
            "budgets",
            "describe-budgets",
            "--account-id",
            await accountId(),
            ...pageArgs(p.limit, p.cursor, NEXT_TOKEN_PAGING),
          ]),
          "Budgets",
          awsBudget,
          "budgets describe-budgets",
          NEXT_TOKEN_PAGING.tokenKey,
        ),
      ),
  );

  reg(
    "aws_budget_get",
    "One AWS budget by name, in the shape aws_budget_list returns; 'budget not found' when the account has none of that name.",
    z.object({ name: budgetName }),
    async (p) => {
      const budget = awsBudget(await describeBudget(p.name));
      if (budget === null) throw new Error("unexpected reply from aws budgets describe-budget");
      return jsonResult(budget);
    },
  );
}

export function registerBudgetWrites(deps: AwsCostToolDeps, access: BudgetAccess): void {
  const { registerWriteTool } = deps;
  const { accountId, describeBudget } = access;

  const budgetScope = (p: { name: string }) => ({ kind: "budget", value: p.name });

  registerWriteTool(
    "aws_budget_create",
    { mutates: "aws.budget.create", recoverable: true, scopeTargetOf: budgetScope },
    "Create an AWS cost budget: a limit of amount in currency (required, never assumed) per timeUnit (DAILY, MONTHLY, QUARTERLY, ANNUALLY; default MONTHLY), with up to 5 alerts, each a percentage of the limit (ACTUAL or FORECASTED spend) emailed to up to 10 addresses. Returns {ok, name}. Undone by aws_budget_delete.",
    z.object({
      name: budgetName,
      amount: budgetAmount,
      currency: currencyCode,
      timeUnit: z.enum(BUDGET_TIME_UNITS).default("MONTHLY"),
      alerts: z.array(budgetAlert).min(1).max(5).optional(),
    }),
    async (p) => {
      const account = await accountId();
      const files: Record<string, unknown> = { budget: budgetDocument(p) };
      if (p.alerts !== undefined) files["notifications"] = notificationsDocument(p.alerts);
      await withScratchJson(files, (urls) =>
        deps.runOk([
          "budgets",
          "create-budget",
          "--account-id",
          account,
          "--budget",
          urls["budget"] ?? "",
          ...(urls["notifications"] === undefined
            ? []
            : ["--notifications-with-subscribers", urls["notifications"]]),
        ]),
      );
      return jsonResult({ ok: true, name: p.name });
    },
  );

  const needsAChange = (p: { amount?: number | undefined; timeUnit?: string | undefined }) =>
    p.amount === undefined && p.timeUnit === undefined ? "give amount or timeUnit" : undefined;

  registerWriteTool(
    "aws_budget_update",
    {
      mutates: "aws.budget.update",
      recoverable: true,
      capturePreState: async (p) => describeBudget(p.name),
      scopeTargetOf: budgetScope,
      refuseBefore: needsAChange,
    },
    "Change an AWS budget's limit amount (in its own currency) or timeUnit. The budget is read and sent back whole (update-budget replaces it), so its filters and period are kept; AWS resets its calculated spend until new usage data arrives. A budget with planned limits per period cannot have its amount set here. Returns {ok, name}.",
    z.object({
      name: budgetName,
      amount: budgetAmount.optional(),
      timeUnit: z.enum(BUDGET_TIME_UNITS).optional(),
    }),
    async (p) => {
      const refusal = needsAChange(p);
      if (refusal !== undefined) throw new Error(refusal);
      const current = await describeBudget(p.name);
      const next = updatedBudgetDocument(current, p);
      const account = await accountId();
      await withScratchJson({ budget: next }, (urls) =>
        deps.runOk([
          "budgets",
          "update-budget",
          "--account-id",
          account,
          "--new-budget",
          urls.budget,
        ]),
      );
      return jsonResult({ ok: true, name: p.name });
    },
  );

  registerWriteTool(
    "aws_budget_delete",
    {
      mutates: "aws.budget.delete",
      // Deleting a budget deletes its notifications and subscribers too; the budget is recorded
      // first so it can be made again, but its alert history cannot.
      recoverable: false,
      capturePreState: async (p) => describeBudget(p.name),
      scopeTargetOf: budgetScope,
    },
    "Delete an AWS budget, with its alerts and their subscribers. Returns {ok, name}.",
    z.object({ name: budgetName }),
    async (p) => {
      await deps.runOk([
        "budgets",
        "delete-budget",
        "--account-id",
        await accountId(),
        "--budget-name",
        p.name,
      ]);
      return jsonResult({ ok: true, name: p.name });
    },
  );
}
