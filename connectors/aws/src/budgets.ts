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
    message: "a budget name may not hold ':', '\\' or '/action/'",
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
