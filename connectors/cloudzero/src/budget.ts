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
  return out;
}
