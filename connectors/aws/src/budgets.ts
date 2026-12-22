/**
 * AWS Budgets (`aws budgets`) in the cost kit's budget shape, the budget-name schema, and the
 * account id every Budgets call needs. Written from the API reference
 * (https://docs.aws.amazon.com/aws-cost-management/latest/APIReference/API_budgets_Budget.html);
 * the reply shapes are UNVERIFIED against a live account.
 */
import { awsCliArg, isRecord } from "../../../shared/cli-json-kit.ts";
import {
  type Budget,
  cliDay,
  currencyOrNull,
  strictNumber,
  textOrNull,
  utcDay,
} from "../../../shared/cost-kit.ts";

/**
 * A budget name as AWS accepts one: 1 to 100 characters, no `:` or `\`, not holding `/action/`
 * (the BudgetName pattern), on top of `awsCliArg`'s refusals.
 */
export const budgetName = awsCliArg
  .min(1)
  .max(100)
  .refine((n) => !/[:\\]/.test(n) && !n.includes("/action/"), {
    message: String.raw`a budget name may not hold ':', '\' or '/action/'`,
  });

const ACCOUNT_ID = /^\d{12}$/;

/**
 * The account id the Budgets calls name: `AWS_ACCOUNT_ID` when it is 12 digits, else the caller's
 * account from `aws sts get-caller-identity`, asked once and remembered.
 */
export function createAccountId(
  env: Readonly<Record<string, string | undefined>>,
  run: (args: readonly string[]) => Promise<unknown>,
): () => Promise<string> {
  let known: string | undefined;
  return async () => {
    if (known !== undefined) return known;
    const fromEnv = env["AWS_ACCOUNT_ID"]?.trim();
    if (fromEnv !== undefined && ACCOUNT_ID.test(fromEnv)) {
      known = fromEnv;
      return known;
    }
    const reply = await run(["sts", "get-caller-identity"]);
    const account = isRecord(reply) ? reply["Account"] : undefined;
    if (typeof account !== "string" || !ACCOUNT_ID.test(account)) {
      throw new Error("could not determine the AWS account id: set AWS_ACCOUNT_ID");
    }
    known = account;
    return known;
  };
}

/** A Budgets time, which the CLI may print as text or as epoch seconds. */
function budgetDay(v: unknown): string | null {
  if (typeof v === "number" && Number.isFinite(v)) {
    const ms = v * 1000;
    return Math.abs(ms) <= 8.64e15 ? cliDay(ms) : null;
  }
  return utcDay(v);
}

function amountOf(v: unknown): number | null {
  return isRecord(v) ? strictNumber(v["Amount"]) : null;
}

/** One budget, or null when it has no name. */
export function awsBudget(raw: unknown): Budget | null {
  if (!isRecord(raw)) return null;
  const name = textOrNull(raw["BudgetName"]);
  if (name === null) return null;
  const limit = isRecord(raw["BudgetLimit"]) ? raw["BudgetLimit"] : {};
  const unit = textOrNull(limit["Unit"]);
  const spend = isRecord(raw["CalculatedSpend"]) ? raw["CalculatedSpend"] : {};
  const period = isRecord(raw["TimePeriod"]) ? raw["TimePeriod"] : {};
  return {
    name,
    type: textOrNull(raw["BudgetType"]),
    period: textOrNull(raw["TimeUnit"]),
    limit: strictNumber(limit["Amount"]),
    unit,
    currency: raw["BudgetType"] === "USAGE" ? null : currencyOrNull(unit),
    actualSpend: amountOf(spend["ActualSpend"]),
    forecastedSpend: amountOf(spend["ForecastedSpend"]),
    startDate: budgetDay(period["Start"]),
    endDate: budgetDay(period["End"]),
  };
}

/** The periods a budget this connector creates may have. */
export const BUDGET_TIME_UNITS = ["DAILY", "MONTHLY", "QUARTERLY", "ANNUALLY"] as const;
export type BudgetTimeUnit = (typeof BUDGET_TIME_UNITS)[number];

/** One alert on a new budget: a percentage of its limit, actual or forecast, sent by email. */
export interface BudgetAlert {
  readonly type: "ACTUAL" | "FORECASTED";
  readonly thresholdPercent: number;
  readonly emails: readonly string[];
}

/** The `--budget` document of `create-budget`: a COST budget, its limit in the caller's currency. */
export function budgetDocument(input: {
  readonly name: string;
  readonly amount: number;
  readonly currency: string;
  readonly timeUnit: BudgetTimeUnit;
}): Record<string, unknown> {
  return {
    BudgetName: input.name,
    BudgetType: "COST",
    TimeUnit: input.timeUnit,
    BudgetLimit: { Amount: String(input.amount), Unit: input.currency },
  };
}

/** The `--notifications-with-subscribers` document: one notification per alert. */
export function notificationsDocument(alerts: readonly BudgetAlert[]): Record<string, unknown>[] {
  return alerts.map((a) => ({
    Notification: {
      NotificationType: a.type,
      ComparisonOperator: "GREATER_THAN",
      Threshold: a.thresholdPercent,
      ThresholdType: "PERCENTAGE",
    },
    Subscribers: a.emails.map((address) => ({ SubscriptionType: "EMAIL", Address: address })),
  }));
}

/**
 * The fields of a budget `update-budget` takes back. `--new-budget` replaces the whole budget, so
 * the current one is read and sent again; everything AWS computes (`CalculatedSpend`,
 * `LastUpdatedTime`, `HealthStatus`, ...) is left out.
 */
const BUDGET_INPUT_FIELDS = [
  "BudgetName",
  "BudgetType",
  "TimeUnit",
  "TimePeriod",
  "BudgetLimit",
  "PlannedBudgetLimits",
  "BudgetLimitDimensions",
  "SpendAttributions",
  "CostFilters",
  "CostTypes",
  "FilterExpression",
  "Metrics",
  "AutoAdjustData",
  "BillingViewArn",
] as const;

/** The `--new-budget` document: the current budget's input fields, with the change applied. */
export function updatedBudgetDocument(
  current: Record<string, unknown>,
  change: {
    readonly amount?: number | undefined;
    readonly timeUnit?: BudgetTimeUnit | undefined;
  },
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of BUDGET_INPUT_FIELDS) {
    if (current[key] !== undefined && current[key] !== null) out[key] = current[key];
  }
  // update-budget takes one limit and one filter set. describe-budget returns the current period's
  // BudgetLimit beside PlannedBudgetLimits, and may return an empty CostFilters beside a
  // FilterExpression.
  keepOneLimitAndFilterSet(out, change);
  if (change.amount !== undefined) setAmount(out, change.amount);
  if (change.timeUnit !== undefined) out["TimeUnit"] = change.timeUnit;
  return out;
}

/** Drops what `describe-budget` returns beside the field `update-budget` takes. */
function keepOneLimitAndFilterSet(
  out: Record<string, unknown>,
  change: { readonly amount?: number | undefined; readonly timeUnit?: BudgetTimeUnit | undefined },
): void {
  if (out["PlannedBudgetLimits"] !== undefined) {
    if (change.amount !== undefined || change.timeUnit !== undefined) {
      throw new Error(
        "this budget has planned limits per period; its amount and timeUnit cannot be set here",
      );
    }
    delete out["BudgetLimit"];
  }
  if (out["FilterExpression"] !== undefined || out["Metrics"] !== undefined) {
    delete out["CostFilters"];
    delete out["CostTypes"];
  } else if (isRecord(out["CostFilters"]) && Object.keys(out["CostFilters"]).length === 0) {
    delete out["CostFilters"];
  }
}

function setAmount(out: Record<string, unknown>, amount: number): void {
  const auto = out["AutoAdjustData"];
  if (isRecord(auto) && auto["AutoAdjustType"] !== undefined) {
    throw new Error("this budget adjusts its own amount from past or forecast spend");
  }
  const limit = isRecord(out["BudgetLimit"]) ? out["BudgetLimit"] : {};
  out["BudgetLimit"] = { ...limit, Amount: String(amount) };
}
