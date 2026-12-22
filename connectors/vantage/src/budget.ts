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
 * ended), the latest-starting if several do; else the next to start (earliest upcoming); else the
 * latest-starting past one; else none.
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
  const upcoming = periods
    .filter((p) => p.startDate > today)
    .reduce<VantagePeriod | null>(
      (best, p) => (best === null || p.startDate < best.startDate ? p : best),
      null,
    );
  return latest(covering) ?? upcoming ?? latest(periods);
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

/** One period a write sends: `YYYY-MM-DD` days (no end means open-ended) and a positive amount. */
export interface PeriodArg {
  readonly startDate: string;
  readonly endDate?: string | undefined;
  readonly amount: number;
}

/** The fields a create or an update may carry, as the tool schemas give them. */
export interface BudgetWriteArgs {
  readonly name?: string | undefined;
  readonly costReportToken?: string | undefined;
  readonly type?: "cost" | "usage" | undefined;
  readonly unit?: string | undefined;
  readonly periods?: readonly PeriodArg[] | undefined;
  readonly cadence?:
    | {
        readonly startsAt: string;
        readonly intervalCount: number;
        readonly intervalUnit: "day" | "week" | "month" | "year";
      }
    | undefined;
}

/** The most periods one write may carry. */
export const MAX_PERIODS = 60;

/**
 * Why a write must be refused before any request, or undefined. Checked by the consent kit's
 * `refuseBefore` AND by the handler, since gateway mode runs no `refuseBefore`. `workspace` is the
 * create's resolved workspace (argument, else `VANTAGE_WORKSPACE_TOKEN`). Days are `YYYY-MM-DD`,
 * so they compare as strings. Whether Vantage's ends are inclusive or exclusive is unverified, so
 * only a strict overlap is refused: two periods that share just a boundary day pass, and Vantage
 * judges them. An open-ended period followed by another always overlaps.
 */
export function budgetRefusal(
  args: BudgetWriteArgs,
  kind: "create" | "update",
  workspace = "",
): string | undefined {
  if (kind === "create" && workspace === "") {
    return "workspaceToken or VANTAGE_WORKSPACE_TOKEN must be set";
  }
  if (
    kind === "update" &&
    args.name === undefined &&
    args.costReportToken === undefined &&
    args.periods === undefined
  ) {
    return "give at least one of name, costReportToken or periods to change";
  }
  if (kind === "create" && args.unit !== undefined && args.type !== "usage") {
    return 'unit is only for a usage budget (type: "usage")';
  }
  return args.periods === undefined ? undefined : periodsRefusal(args.periods);
}

/** Why the periods of a write are refused: their count, a reversed one, or two that overlap. */
function periodsRefusal(periods: readonly PeriodArg[]): string | undefined {
  if (periods.length === 0) return "periods must hold at least one period";
  if (periods.length > MAX_PERIODS) return `at most ${String(MAX_PERIODS)} periods`;
  for (const p of periods) {
    if (p.endDate !== undefined && p.endDate < p.startDate) {
      return `a period ends (${p.endDate}) before it starts (${p.startDate})`;
    }
  }
  const sorted = [...periods].sort((a, b) => a.startDate.localeCompare(b.startDate));
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const next = sorted[i];
    if (
      prev !== undefined &&
      next !== undefined &&
      (prev.endDate === undefined || prev.endDate > next.startDate)
    ) {
      return `periods starting ${prev.startDate} and ${next.startDate} overlap`;
    }
  }
  return undefined;
}

/**
 * The request body of a create or an update, in Vantage's names. A field not given is absent, so
 * an update leaves it as it is. `workspace` is sent as `workspace_token` when given (create only).
 */
export function budgetBody(args: BudgetWriteArgs, workspace?: string): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (args.name !== undefined) body["name"] = args.name;
  if (workspace !== undefined) body["workspace_token"] = workspace;
  if (args.costReportToken !== undefined) body["cost_report_token"] = args.costReportToken;
  if (args.type !== undefined) body["type"] = args.type;
  if (args.unit !== undefined) body["unit"] = args.unit;
  if (args.periods !== undefined) {
    body["periods"] = args.periods.map((p) => ({
      start_at: p.startDate,
      ...(p.endDate === undefined ? {} : { end_at: p.endDate }),
      amount: p.amount,
    }));
  }
  if (args.cadence !== undefined) {
    body["period_cadence"] = {
      starts_at: args.cadence.startsAt,
      interval_count: args.cadence.intervalCount,
      interval_unit: args.cadence.intervalUnit,
    };
  }
  return body;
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
      cadence?.intervalCount != null && cadence.intervalUnit !== null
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
