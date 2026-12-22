import {
  type Budget,
  finiteNumber,
  strictNumber,
  textOrNull,
  utcDay,
} from "../../../shared/cost-kit.ts";
import { asRecord } from "../../../shared/search-filter.ts";

/** One budget period: `YYYY-MM-DD` UTC days, an open end as null, the amount as a number. */
export interface VantagePeriod {
  readonly startDate: string;
  readonly endDate: string | null;
  readonly amount: number | null;
}

/** How Vantage repeats the budget's periods (`period_cadence`). */
export interface VantageCadence {
  readonly startsAt: string | null;
  readonly intervalCount: number | null;
  readonly intervalUnit: string | null;
}

/**
 * A Vantage budget as the cost kit's {@link Budget}, plus what a Vantage write needs to name it.
 * The kit's `limit`, `startDate`, `endDate` and `actualSpend` describe the CURRENT period (see
 * {@link currentPeriod}); `periods` carries every period as Vantage holds it.
 */
export type VantageBudget = Budget & {
  readonly token: string;
  readonly costReportToken: string | null;
  readonly workspaceToken: string | null;
  readonly periods: readonly VantagePeriod[];
  readonly cadence: VantageCadence | null;
};

function arrayOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** The periods with a readable start day; an absent or unreadable end is open (null). */
function readPeriods(value: unknown): VantagePeriod[] {
  return arrayOf(value).flatMap((raw) => {
    const p = asRecord(raw);
    const startDate = utcDay(p?.["start_at"]);
    if (p === undefined || startDate === null) return [];
    return [{ startDate, endDate: utcDay(p["end_at"]), amount: strictNumber(p["amount"]) }];
  });
}

function readCadence(value: unknown): VantageCadence | null {
  const c = asRecord(value);
  if (c === undefined) return null;
  const count = finiteNumber(c["interval_count"]);
  return {
    startsAt: utcDay(c["starts_at"]),
    intervalCount: count !== null && Number.isInteger(count) ? count : null,
    intervalUnit: textOrNull(c["interval_unit"]),
  };
}

/**
 * The period the kit fields describe: one that covers `today` (started, and open or not yet
 * ended), the latest-starting if several do; else the latest-starting of all; else none.
 * Days are `YYYY-MM-DD`, so they compare as strings.
 */
export function currentPeriod(
  periods: readonly VantagePeriod[],
  today: string,
): VantagePeriod | null {
  const latest = (list: readonly VantagePeriod[]): VantagePeriod | null =>
    list.reduce<VantagePeriod | null>(
      (best, p) => (best === null || p.startDate > best.startDate ? p : best),
      null,
    );
  const covering = periods.filter(
    (p) => p.startDate <= today && (p.endDate === null || p.endDate >= today),
  );
  return latest(covering) ?? latest(periods);
}

/** The `actual` of the latest performance entry dated inside `period`, entries in any order. */
function actualSpendIn(performance: unknown, period: VantagePeriod | null): number | null {
  if (period === null) return null;
  let bestDay: string | null = null;
  let best: number | null = null;
  for (const raw of arrayOf(performance)) {
    const entry = asRecord(raw);
    const day = utcDay(entry?.["date"]);
    if (entry === undefined || day === null) continue;
    if (day < period.startDate || (period.endDate !== null && day > period.endDate)) continue;
    if (bestDay === null || day > bestDay) {
      bestDay = day;
      best = strictNumber(entry["actual"]);
    }
  }
  return best;
}

/**
 * One Vantage budget, or null when it has no token or no name. `todayIso` is the UTC day
 * (`YYYY-MM-DD`) the current period is judged against. Vantage budgets carry no currency, and
 * Vantage gives no forecast here, so both are null.
 */
export function vantageBudget(raw: unknown, todayIso: string): VantageBudget | null {
  const b = asRecord(raw);
  const token = textOrNull(b?.["token"]);
  const name = textOrNull(b?.["name"]);
  if (b === undefined || token === null || name === null) return null;
  const periods = readPeriods(b["periods"]);
  const current = currentPeriod(periods, todayIso);
  const cadence = readCadence(b["period_cadence"]);
  return {
    token,
    name,
    type: textOrNull(b["type"]),
    unit: textOrNull(b["unit"]),
    period:
      cadence !== null && cadence.intervalCount !== null && cadence.intervalUnit !== null
        ? `${String(cadence.intervalCount)} ${cadence.intervalUnit}`
        : null,
    limit: current?.amount ?? null,
    currency: null,
    actualSpend: actualSpendIn(b["performance"], current),
    forecastedSpend: null,
    startDate: current?.startDate ?? null,
    endDate: current?.endDate ?? null,
    costReportToken: textOrNull(b["cost_report_token"]),
    workspaceToken: textOrNull(b["workspace_token"]),
    periods,
    cadence,
  };
}
