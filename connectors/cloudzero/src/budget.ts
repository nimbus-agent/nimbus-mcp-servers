import { type Budget, strictNumber, textOrNull } from "../../../shared/cost-kit.ts";
import { asRecord } from "../../../shared/search-filter.ts";

/** One month's planned spend: `month` is `YYYY-MM`. */
export interface MonthlyLimit {
  readonly month: string;
  readonly amount: number | null;
}

/** One alert threshold: at `percent` of the month's limit, alert the view's recipients if `enabled`. */
export interface BudgetAlert {
  readonly percent: number;
  readonly enabled: boolean;
}

/** A CloudZero budget: the cost kit's budget, plus CloudZero's own fields. */
export type CloudzeroBudget = Budget & {
  readonly id: string;
  readonly viewId: string | null;
  readonly monthlyLimits: readonly MonthlyLimit[];
  /** Planned-limit entries whose key is not a month, left out of `monthlyLimits`. */
  readonly skippedMonths: number;
  readonly alerts: readonly BudgetAlert[];
  readonly created: string | null;
  readonly lastUpdated: string | null;
};

const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;

/** `YYYY-MM` of a planned-limit key (`2026-12-01T00:00:00+00:00`), or null when it is not one. */
export function monthOfKey(key: string): string | null {
  const month = key.slice(0, 7);
  return MONTH.test(month) ? month : null;
}

/** The `planned_limits.monthly` map of a raw budget, or undefined. */
export function plannedMonthly(raw: unknown): Record<string, unknown> | undefined {
  return asRecord(asRecord(asRecord(raw)?.["planned_limits"])?.["monthly"]);
}

/** The alert percent a key names, 1 to 100, or null. */
export function percentOfKey(key: string): number | null {
  if (!/^\d{1,3}$/.test(key)) return null;
  const percent = Number(key);
  return percent >= 1 && percent <= 100 ? percent : null;
}

function monthlyLimitsOf(raw: unknown): { limits: MonthlyLimit[]; skipped: number } {
  const limits: MonthlyLimit[] = [];
  let skipped = 0;
  for (const [key, value] of Object.entries(plannedMonthly(raw) ?? {})) {
    const month = monthOfKey(key);
    if (month === null) {
      skipped++;
      continue;
    }
    limits.push({ month, amount: strictNumber(asRecord(value)?.["amount"]) });
  }
  limits.sort((a, b) => a.month.localeCompare(b.month));
  return { limits, skipped };
}

function alertsOf(value: unknown): BudgetAlert[] {
  const alerts: BudgetAlert[] = [];
  for (const [key, flag] of Object.entries(asRecord(value) ?? {})) {
    const percent = percentOfKey(key);
    if (percent !== null) alerts.push({ percent, enabled: flag === "Y" });
  }
  return alerts.sort((a, b) => a.percent - b.percent);
}

/** `YYYY-MM-DD` of the first and last day of the UTC month holding `ms`. */
function monthWindow(ms: number): { startDate: string; endDate: string } {
  const now = new Date(ms);
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  return {
    startDate: new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10),
    endDate: new Date(Date.UTC(year, month + 1, 0)).toISOString().slice(0, 10),
  };
}

/**
 * The budget in `raw`, or null when it has no id or name. `limit` and `actualSpend` are the
 * current month's, from `current` (asked for with `expand=current`); without it, `limit` is this
 * UTC month's planned amount and there is no window. CloudZero reports no currency.
 */
export function cloudzeroBudget(raw: unknown, nowMs: number): CloudzeroBudget | null {
  const record = asRecord(raw);
  const id = textOrNull(record?.["id"]);
  const name = textOrNull(record?.["name"]);
  if (record === undefined || id === null || name === null) return null;
  const { limits, skipped } = monthlyLimitsOf(record);
  const window = monthWindow(nowMs);
  const current = asRecord(record["current"]);
  const thisMonth = limits.find((l) => l.month === window.startDate.slice(0, 7));
  return {
    id,
    name,
    type: textOrNull(record["cost_type"]),
    period: textOrNull(record["granularity"]),
    limit: current === undefined ? (thisMonth?.amount ?? null) : strictNumber(current["planned"]),
    unit: null,
    currency: null,
    actualSpend: current === undefined ? null : strictNumber(current["actual"]),
    forecastedSpend: null,
    startDate: current === undefined ? null : window.startDate,
    endDate: current === undefined ? null : window.endDate,
    viewId: textOrNull(asRecord(record["view"])?.["id"]),
    monthlyLimits: limits,
    skippedMonths: skipped,
    alerts: alertsOf(record["alerts"]),
    created: textOrNull(record["created"]),
    lastUpdated: textOrNull(record["last_updated"]),
  };
}

/** The fields of a raw budget a restore needs, as CloudZero wrote them. A budget holds no recipients. */
const PRE_STATE_KEYS = [
  "id",
  "name",
  "view",
  "planned_limits",
  "alerts",
  "cost_type",
  "granularity",
  "created",
  "last_updated",
] as const;

/** A raw budget cut to the fields a restore needs. */
export function budgetPreState(raw: unknown): Record<string, unknown> {
  const record = asRecord(raw) ?? {};
  const out: Record<string, unknown> = {};
  for (const key of PRE_STATE_KEYS) {
    if (record[key] !== undefined) out[key] = record[key];
  }
  // The view by its id alone: a view holds alert recipients, and an audit record must not.
  if (record["view"] !== undefined)
    out["view"] = { id: textOrNull(asRecord(record["view"])?.["id"]) };
  return out;
}

/** What the budget writes take: months as `YYYY-MM`, amounts in the billing currency. */
export interface BudgetWriteArgs {
  readonly name?: string | undefined;
  readonly viewId?: string | undefined;
  readonly monthlyLimits?:
    | readonly { readonly month: string; readonly amount: number }[]
    | undefined;
  readonly alerts?: readonly { readonly percent: number; readonly enabled: boolean }[] | undefined;
}

/** The key CloudZero writes for a new month. */
function monthKey(month: string): string {
  return `${month}-01T00:00:00+00:00`;
}

function amountText(amount: number): string {
  return amount.toFixed(2);
}

function flag(enabled: boolean): "Y" | "N" {
  return enabled ? "Y" : "N";
}

/** Why `args` will be refused (a month or a percent named twice), or undefined. */
export function budgetRefusal(args: BudgetWriteArgs): string | undefined {
  const months = new Set<string>();
  for (const { month } of args.monthlyLimits ?? []) {
    if (months.has(month)) return `monthlyLimits names ${month} twice`;
    months.add(month);
  }
  const percents = new Set<number>();
  for (const { percent } of args.alerts ?? []) {
    if (percents.has(percent)) return `alerts names ${percent}% twice`;
    percents.add(percent);
  }
  return undefined;
}

/** {@link budgetRefusal}, plus an update that names nothing to change. */
export function budgetUpdateRefusal(args: BudgetWriteArgs): string | undefined {
  if (
    args.name === undefined &&
    args.viewId === undefined &&
    args.monthlyLimits === undefined &&
    args.alerts === undefined
  ) {
    return "give at least one of name, viewId, monthlyLimits or alerts";
  }
  return budgetRefusal(args);
}

/** The `POST /v2/budgets` body. */
export function budgetCreateBody(
  args: BudgetWriteArgs & { readonly name: string; readonly viewId: string },
): Record<string, unknown> {
  const monthly: Record<string, unknown> = {};
  for (const { month, amount } of args.monthlyLimits ?? []) {
    monthly[monthKey(month)] = { amount: amountText(amount) };
  }
  const body: Record<string, unknown> = {
    name: args.name,
    view: { id: args.viewId },
    planned_limits: { monthly },
  };
  if (args.alerts !== undefined) {
    const alerts: Record<string, string> = {};
    for (const { percent, enabled } of args.alerts) alerts[String(percent)] = flag(enabled);
    body["alerts"] = alerts;
  }
  return body;
}

/** The stored months with the given ones laid over them. */
function mergedMonths(
  read: unknown,
  limits: NonNullable<BudgetWriteArgs["monthlyLimits"]>,
): Record<string, unknown> {
  const monthly: Record<string, unknown> = { ...plannedMonthly(read) };
  const storedKey = new Map<string, string>();
  for (const key of Object.keys(monthly)) {
    const month = monthOfKey(key);
    if (month !== null && !storedKey.has(month)) storedKey.set(month, key);
  }
  for (const { month, amount } of limits) {
    const key = storedKey.get(month) ?? monthKey(month);
    monthly[key] = { ...asRecord(monthly[key]), amount: amountText(amount) };
  }
  return monthly;
}

/** The stored alerts with the given ones laid over them. */
function mergedAlerts(
  read: unknown,
  given: NonNullable<BudgetWriteArgs["alerts"]>,
): Record<string, unknown> {
  const alerts: Record<string, unknown> = { ...asRecord(asRecord(read)?.["alerts"]) };
  const storedKey = new Map<number, string>();
  for (const key of Object.keys(alerts)) {
    const percent = percentOfKey(key);
    if (percent !== null && !storedKey.has(percent)) storedKey.set(percent, key);
  }
  for (const { percent, enabled } of given) {
    alerts[storedKey.get(percent) ?? String(percent)] = flag(enabled);
  }
  return alerts;
}

/**
 * The `PATCH /v2/budgets/{id}` body. CloudZero does not say whether a PATCH merges `planned_limits`
 * and `alerts` or replaces them, so each map sent is the whole map: the stored one, every key and
 * value kept as CloudZero wrote it, with the given entries laid over it. A given month replaces the
 * stored entry for that month under the stored key; a new month gets a key of its own. The result
 * is the same either way, and no stored month or alert is dropped.
 */
export function budgetUpdateBody(read: unknown, args: BudgetWriteArgs): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (args.name !== undefined) body["name"] = args.name;
  if (args.viewId !== undefined) body["view"] = { id: args.viewId };
  if (args.monthlyLimits !== undefined) {
    body["planned_limits"] = { monthly: mergedMonths(read, args.monthlyLimits) };
  }
  if (args.alerts !== undefined) body["alerts"] = mergedAlerts(read, args.alerts);
  return body;
}
