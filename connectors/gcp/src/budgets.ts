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
