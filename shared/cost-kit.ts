/**
 * cost-kit — the shapes every cost connector returns, and the readers they build them with.
 *
 * An agent reads spend from Vantage, Kubecost, OpenCost (and, in later steps, the clouds and the
 * FinOps platforms) through the same two shapes: a {@link CostRow} (one amount for one UTC day for
 * one group) and a {@link Recommendation} (one cost-saving recommendation). Each vendor keeps its
 * own mapping into them; this file holds only what is common.
 *
 * The rule every mapper follows: a number that cannot be read is never coerced. A row whose amount
 * is not a finite number is dropped and counted in `skipped`; a component cost that is not finite is
 * left out of `breakdown`; a missing currency is `null`, never assumed.
 *
 * Design: docs/superpowers/specs/2026-12-20-cost-connectors-design.md.
 */

const DAY_MS = 86_400_000;

/** 9999-12-31T23:59:59.999Z: the largest epoch-millisecond value a tool argument may carry. */
export const MAX_EPOCH_MS = 253_402_300_799_999;

/** One dimension a cost row belongs to. A `tag:<key>` name is a tag; `null` means "not tagged". */
export interface CostGroup {
  readonly name: string;
  readonly value: string | null;
}

/** One amount for one UTC day for one group. */
export interface CostRow {
  /** `YYYY-MM-DD`, UTC. */
  readonly date: string;
  /** A finite number. */
  readonly amount: number;
  /** Three letters as the vendor wrote them, else null (unknown, never assumed). */
  readonly currency: string | null;
  /** The dimensions, in the vendor's grouping order. */
  readonly groups: readonly CostGroup[];
  /** The vendor's component costs, finite ones only. */
  readonly breakdown?: Readonly<Record<string, number>>;
  /** Non-money measures, such as minutes. */
  readonly usage?: Readonly<Record<string, number>>;
  /** Context that is not a grouping. */
  readonly attributes?: Readonly<Record<string, string>>;
}

/** An estimated saving, in the vendor's own period: never converted between periods. */
export interface SavingEstimate {
  readonly amount: number | null;
  readonly period: "day" | "month" | "year";
  readonly currency: string | null;
}

/** One cost-saving recommendation. */
export interface Recommendation {
  /** The vendor's own id, verbatim. */
  readonly id: string;
  readonly provider: string | null;
  readonly accountId: string | null;
  readonly service: string | null;
  readonly resource: string | null;
  readonly description: string | null;
  readonly type: string | null;
  readonly category: string | null;
  readonly saving: SavingEstimate;
  readonly resourcesAffected: number | null;
  /** The vendor's timestamp text, verbatim. */
  readonly createdAt: string | null;
  readonly documentationUrl: string | null;
  readonly status: string | null;
}

/**
 * One budget. Nothing in it is guessed: a limit or a spend that cannot be read is `null`, the limit's
 * unit is kept as the vendor wrote it (a usage budget's unit is `GB` or `Hrs`), and `currency` is
 * that unit only when it is three letters.
 */
export interface Budget {
  readonly name: string;
  /** The vendor's budget type, verbatim (COST, USAGE, ...). */
  readonly type: string | null;
  /** The vendor's period, verbatim (MONTHLY, QUARTERLY, ...). */
  readonly period: string | null;
  readonly limit: number | null;
  readonly unit: string | null;
  readonly currency: string | null;
  readonly actualSpend: number | null;
  readonly forecastedSpend: number | null;
  /** `YYYY-MM-DD`, UTC. */
  readonly startDate: string | null;
  readonly endDate: string | null;
}

/** One page of a cost listing. `skipped` counts the vendor rows that could not be read. */
export interface CostListPage<T> {
  readonly items: readonly T[];
  readonly nextCursor: string | null;
  readonly skipped: number;
}

const NUMERIC_CHARS = /^[-+.\deE]+$/;

/** A finite number, or a string spelling one (sign, decimal point, exponent); anything else is null. */
export function strictNumber(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string" && NUMERIC_CHARS.test(value.trim())) {
    const n = Number(value.trim());
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** A finite JSON number; a numeric string is not accepted. */
export function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** `YYYY-MM-DD` of a date or timestamp string in UTC, or null when it does not parse. */
export function utcDay(value: unknown): string | null {
  if (typeof value !== "string" || value === "") {
    return null;
  }
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : null;
}

/** A non-empty string, else null. */
export function textOrNull(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/** Three letters as written, else null. */
export function currencyOrNull(value: unknown): string | null {
  return typeof value === "string" && /^[A-Za-z]{3}$/.test(value) ? value : null;
}

/** `YYYY-MM-DD` of an instant, UTC: a window's first day as a vendor CLI takes it. */
export function cliDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * The exclusive end day of a window that ends at `ms`: that day when `ms` is UTC midnight, else the
 * next day, so the day `ms` falls in is inside the window.
 */
export function cliEndDay(ms: number): string {
  return cliDay(Math.ceil(ms / DAY_MS) * DAY_MS);
}

export interface CostWindowOptions {
  /** The longest window one call may ask for; absent means no cap. */
  readonly maxDays?: number;
  /** The start when `sinceMs` is absent, in days before the end; null leaves the start open. */
  readonly defaultDays: number | null;
}

/**
 * The window to ask a vendor for. The end is `untilMs` (default now); the start is `sinceMs` (or
 * `defaultDays` before the end) moved back to UTC midnight, so day bins line up with UTC days. The
 * endpoints are compared BEFORE the start is rounded, so a reversed pair is refused rather than
 * widened into a query.
 */
export function costWindow(
  sinceMs: number | undefined,
  untilMs: number | undefined,
  nowMs: number,
  options: CostWindowOptions,
): { readonly startMs: number | null; readonly endMs: number } {
  const endMs = untilMs ?? nowMs;
  let since: number | undefined = sinceMs;
  if (since === undefined && options.defaultDays !== null) {
    since = endMs - options.defaultDays * DAY_MS;
  }
  if (since === undefined) {
    return { startMs: null, endMs };
  }
  if (endMs <= since) {
    throw new Error("untilMs must be after sinceMs");
  }
  const startMs = Math.floor(since / DAY_MS) * DAY_MS;
  if (options.maxDays !== undefined && endMs - startMs > options.maxDays * DAY_MS) {
    throw new Error(`the window may not exceed ${String(options.maxDays)} days`);
  }
  return { startMs, endMs };
}

export interface LargestGroups {
  readonly items: CostRow[];
  readonly groupsLeftOut: number;
  /** What the left-out groups add up to, credits subtracted. */
  readonly amountLeftOut: number;
}

/** The rows of the `limit` largest groups by absolute total, and what the others add up to. */
export function largestGroups(
  groups: readonly (readonly CostRow[])[],
  limit: number,
): LargestGroups {
  const ranked = groups
    .filter((rows) => rows.length > 0)
    .map((rows) => ({ rows, total: rows.reduce((sum, row) => sum + row.amount, 0) }))
    .sort((a, b) => Math.abs(b.total) - Math.abs(a.total));
  const leftOut = ranked.slice(limit);
  return {
    items: ranked.slice(0, limit).flatMap((group) => group.rows),
    groupsLeftOut: leftOut.length,
    amountLeftOut: leftOut.reduce((sum, group) => sum + group.total, 0),
  };
}

/** What the budget entries of `month` add up to, or null when there are none or one is unreadable. */
export function monthTotal(
  entries: readonly { readonly month: string; readonly amount: number | null }[],
  month: string,
): number | null {
  const amounts = entries.filter((e) => e.month === month).map((e) => e.amount);
  if (amounts.length === 0) return null;
  let sum = 0;
  for (const amount of amounts) {
    if (amount === null) return null;
    sum += amount;
  }
  return sum;
}

/** The last day of `YYYY-MM`, as `YYYY-MM-DD`. */
export function lastDayOfMonth(month: string): string {
  return cliDay(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0));
}
