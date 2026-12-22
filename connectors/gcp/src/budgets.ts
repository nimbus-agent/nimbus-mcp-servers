/**
 * Billing Budget API v1 budgets in the cost kit's shape, and the bodies the budget writes send
 * (https://cloud.google.com/billing/docs/reference/budget/rest/v1/billingAccounts.budgets).
 *
 * The API returns no spend: `actualSpend` and `forecastedSpend` are always null, and the billing
 * export (`gcp_cost_list`) is where spend is read. An amount is a `google.type.Money`: a whole
 * `units` string and `nanos` of the same sign. Anything else is unknown, never coerced.
 */
import {
  type Budget,
  type CostListPage,
  currencyOrNull,
  textOrNull,
} from "../../../shared/cost-kit.ts";

export type GcpBudget = Budget & { readonly displayName: string | null };

function record(v: unknown): Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}

const NANOS_PER_UNIT = 1_000_000_000;

/** A `google.type.Money` amount, or null when it is not one exactly. */
export function moneyAmount(m: unknown): number | null {
  if (typeof m !== "object" || m === null || Array.isArray(m)) return null;
  const r = m as Record<string, unknown>;
  if (r["units"] === undefined && r["nanos"] === undefined) return null;
  const unitsRaw = r["units"] ?? "0";
  if (typeof unitsRaw !== "string" || !/^-?\d{1,15}$/.test(unitsRaw)) return null;
  const nanos = r["nanos"] ?? 0;
  if (typeof nanos !== "number" || !Number.isInteger(nanos) || Math.abs(nanos) >= NANOS_PER_UNIT)
    return null;
  const units = Number(unitsRaw);
  if ((units > 0 && nanos < 0) || (units < 0 && nanos > 0)) return null;
  return units + nanos / NANOS_PER_UNIT;
}

/** A `google.type.Date` as `YYYY-MM-DD`, or null. */
function googleDay(d: unknown): string | null {
  const r = record(d);
  const [y, m, day] = [r["year"], r["month"], r["day"]];
  if (typeof y !== "number" || typeof m !== "number" || typeof day !== "number") return null;
  const t = Date.UTC(y, m - 1, day);
  const s = new Date(t).toISOString().slice(0, 10);
  return Number.isFinite(t) &&
    s ===
      `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(day).padStart(2, "0")}`
    ? s
    : null;
}

export function toBudget(raw: unknown): GcpBudget | null {
  const r = record(raw);
  const name = textOrNull(r["name"]);
  if (name === null) return null;
  const filter = record(r["budgetFilter"]);
  const custom = record(filter["customPeriod"]);
  const specified = record(record(r["amount"])["specifiedAmount"]);
  const isSpecified = Object.keys(specified).length > 0;
  const currency = isSpecified ? currencyOrNull(specified["currencyCode"]) : null;
  return {
    name,
    displayName: textOrNull(r["displayName"]),
    type: "COST",
    period: Object.keys(custom).length > 0 ? "CUSTOM" : textOrNull(filter["calendarPeriod"]),
    limit: isSpecified ? moneyAmount(specified) : null,
    unit: currency,
    currency,
    actualSpend: null,
    forecastedSpend: null,
    startDate: googleDay(custom["startDate"]),
    endDate: googleDay(custom["endDate"]),
  };
}

/** One page of a billing account's budgets. A null reply is an empty page. */
export function budgetPage(reply: unknown): CostListPage<GcpBudget> {
  const r = record(reply);
  const list = Array.isArray(r["budgets"]) ? r["budgets"] : [];
  const items: GcpBudget[] = [];
  let skipped = 0;
  for (const raw of list) {
    const b = toBudget(raw);
    if (b === null) skipped += 1;
    else items.push(b);
  }
  return { items, nextCursor: textOrNull(r["nextPageToken"]), skipped };
}

/** The budget's concurrency token, as the API wrote it. */
export function etagOf(raw: unknown): string | null {
  return textOrNull(record(raw)["etag"]);
}

export const SPEND_BASES = ["CURRENT_SPEND", "FORECASTED_SPEND"] as const;
export const CALENDAR_PERIODS = ["MONTH", "QUARTER", "YEAR"] as const;

export interface BudgetThreshold {
  /** Percent of the budget, 0-1000; sent as a fraction. */
  readonly percent: number;
  readonly basis?: (typeof SPEND_BASES)[number] | undefined;
}

/** What a budget write takes; create and update share it, and each refuses what it cannot use. */
export interface BudgetChange {
  readonly displayName?: string | undefined;
  readonly amount?: number | undefined;
  readonly currency?: string | undefined;
  readonly lastPeriodAmount?: boolean | undefined;
  readonly calendarPeriod?: (typeof CALENDAR_PERIODS)[number] | undefined;
  readonly customPeriod?:
    | { readonly startDate: string; readonly endDate?: string | undefined }
    | undefined;
  readonly projectNumbers?: readonly string[] | undefined;
  readonly thresholds?: readonly BudgetThreshold[] | undefined;
  readonly notificationChannels?: readonly string[] | undefined;
}

/** The first day a budget's custom period may start after. */
const EARLIEST_START = "2017-01-01";

/**
 * Why a budget write is refused, or undefined. Called by `refuseBefore` (standalone) and again by
 * the handler, since gateway mode runs no `refuseBefore`.
 */
export function budgetRefusal(c: BudgetChange, kind: "create" | "update"): string | undefined {
  const fields = kind === "create" ? createRefusal(c) : updateRefusal(c);
  if (fields !== undefined) return fields;
  if (c.currency !== undefined && c.amount === undefined)
    return "currency is given only with amount";
  return periodRefusal(c.customPeriod) ?? thresholdRefusal(c.thresholds ?? []);
}

/** Why the fields of a create do not name exactly one budget, or undefined. */
function createRefusal(c: BudgetChange): string | undefined {
  const specified = c.amount !== undefined;
  if (specified === (c.lastPeriodAmount === true)) {
    return "give either amount with currency, or lastPeriodAmount: true";
  }
  if (specified && c.currency === undefined)
    return "amount needs its currency (the billing account's)";
  if (c.calendarPeriod !== undefined && c.customPeriod !== undefined) {
    return "give calendarPeriod or customPeriod, not both";
  }
  if (c.lastPeriodAmount === true && c.customPeriod !== undefined) {
    return "lastPeriodAmount follows a calendar period; it cannot be used with customPeriod";
  }
  return undefined;
}

function updateRefusal(c: BudgetChange): string | undefined {
  const changes = [c.displayName, c.amount, c.thresholds, c.notificationChannels];
  return changes.every((v) => v === undefined)
    ? "nothing to change: give displayName, amount, thresholds or notificationChannels (currency alone is not a change)"
    : undefined;
}

function periodRefusal(period: BudgetChange["customPeriod"]): string | undefined {
  if (period === undefined) return undefined;
  if (period.startDate <= EARLIEST_START)
    return `a custom period must start after ${EARLIEST_START}`;
  if (period.endDate !== undefined && period.endDate < period.startDate) {
    return "the custom period's endDate must be on or after its startDate";
  }
  return undefined;
}

function thresholdRefusal(thresholds: NonNullable<BudgetChange["thresholds"]>): string | undefined {
  const seen = new Set<string>();
  for (const t of thresholds) {
    const key = `${String(t.percent)}/${t.basis ?? "CURRENT_SPEND"}`;
    if (seen.has(key))
      return `the threshold ${String(t.percent)}% of ${t.basis ?? "CURRENT_SPEND"} is given twice`;
    seen.add(key);
  }
  return undefined;
}

/** An amount as a `google.type.Money`, rounded to nanos, with a rounded billion carried into units. */
export function toMoney(
  amount: number,
  currency: string,
): { currencyCode: string; units: string; nanos: number } {
  let units = Math.trunc(amount);
  let nanos = Math.round((amount - units) * NANOS_PER_UNIT);
  if (Math.abs(nanos) >= NANOS_PER_UNIT) {
    units += Math.sign(nanos);
    nanos = 0;
  }
  return { currencyCode: currency, units: String(units), nanos };
}

function googleDate(day: string): { year: number; month: number; day: number } {
  const [y = 0, m = 0, d = 0] = day.split("-").map(Number);
  return { year: y, month: m, day: d };
}

const thresholdRules = (ts: readonly BudgetThreshold[]) =>
  ts.map((t) => ({ thresholdPercent: t.percent / 100, spendBasis: t.basis ?? "CURRENT_SPEND" }));

/** The body of a create; `budgetRefusal(c, "create")` has passed. */
export function createBudgetBody(c: BudgetChange): Record<string, unknown> {
  const filter: Record<string, unknown> = {};
  if (c.projectNumbers !== undefined && c.projectNumbers.length > 0) {
    filter["projects"] = c.projectNumbers.map((n) => `projects/${n}`);
  }
  if (c.customPeriod !== undefined) {
    filter["customPeriod"] = {
      startDate: googleDate(c.customPeriod.startDate),
      ...(c.customPeriod.endDate === undefined
        ? {}
        : { endDate: googleDate(c.customPeriod.endDate) }),
    };
  } else {
    filter["calendarPeriod"] = c.calendarPeriod ?? "MONTH";
  }
  return {
    displayName: c.displayName,
    budgetFilter: filter,
    amount:
      c.lastPeriodAmount === true
        ? { lastPeriodAmount: {} }
        : { specifiedAmount: toMoney(c.amount ?? 0, c.currency ?? "") },
    thresholdRules: thresholdRules(c.thresholds ?? []),
    ...(c.notificationChannels === undefined
      ? {}
      : { notificationsRule: { monitoringNotificationChannels: [...c.notificationChannels] } }),
  };
}

/**
 * The PATCH of an update: only the fields given, named in `updateMask`, and the etag read so a
 * budget changed in between is refused. An amount without a currency keeps the budget's own.
 */
export function budgetPatch(
  current: unknown,
  c: BudgetChange,
): { body: Record<string, unknown>; updateMask: string } {
  const body: Record<string, unknown> = {};
  const mask: string[] = [];
  if (c.displayName !== undefined) {
    body["displayName"] = c.displayName;
    mask.push("displayName");
  }
  if (c.amount !== undefined) {
    const held = currencyOrNull(
      record(record(record(current)["amount"])["specifiedAmount"])["currencyCode"],
    );
    const currency = c.currency ?? held;
    if (currency === null) {
      throw new Error(
        "the budget follows last period's spend; give currency with amount to set a fixed one",
      );
    }
    body["amount"] = { specifiedAmount: toMoney(c.amount, currency) };
    mask.push("amount");
  }
  if (c.thresholds !== undefined) {
    body["thresholdRules"] = thresholdRules(c.thresholds);
    mask.push("thresholdRules");
  }
  if (c.notificationChannels !== undefined) {
    body["notificationsRule"] = { monitoringNotificationChannels: [...c.notificationChannels] };
    mask.push("notificationsRule.monitoringNotificationChannels");
  }
  const etag = etagOf(current);
  // Without an etag the PATCH would overwrite a change made in between, which the tool promises not to.
  if (etag === null)
    throw new Error("the budget came back without an etag, so it cannot be updated safely");
  body["etag"] = etag;
  return { body, updateMask: mask.join(",") };
}
