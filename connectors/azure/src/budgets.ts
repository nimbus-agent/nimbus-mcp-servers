/**
 * Azure Consumption budgets as the cost kit's `Budget`. Pure: no network.
 *
 * Reply (https://learn.microsoft.com/en-us/rest/api/consumption/budgets, api-version 2026-06-01):
 * `{name, eTag, properties{amount, category, timeGrain, timePeriod{startDate, endDate},
 * currentSpend{amount, unit}, forecastSpend{amount, unit}, notifications, filter}}`. Nothing is
 * guessed: an amount that is not a number is null, the unit is the spend's as written, and it is a
 * currency only for a Cost budget and only when it is three letters.
 */
import {
  type Budget,
  type CostListPage,
  currencyOrNull,
  strictNumber,
  textOrNull,
} from "../../../shared/cost-kit.ts";
import { skipTokenOf } from "./arm.ts";
import { armDay } from "./arm-paths.ts";

export const BUDGET_API_VERSION = "2026-06-01";

/** The properties a budget PUT may carry; read-only ones (spend) are never sent back. */
export const WRITABLE_BUDGET_PROPERTIES = [
  "category",
  "amount",
  "timeGrain",
  "timePeriod",
  "filter",
  "notifications",
] as const;

function record(v: unknown): Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}

/** One budget, or null when it has no name. */
export function toBudget(raw: unknown): Budget | null {
  const r = record(raw);
  const name = textOrNull(r["name"]);
  if (name === null) return null;
  const p = record(r["properties"]);
  const current = record(p["currentSpend"]);
  const forecast = record(p["forecastSpend"]);
  const unit = textOrNull(current["unit"]) ?? textOrNull(forecast["unit"]);
  const type = textOrNull(p["category"]);
  const period = record(p["timePeriod"]);
  return {
    name,
    type,
    period: textOrNull(p["timeGrain"]),
    limit: strictNumber(p["amount"]),
    unit,
    currency: type === "Cost" ? currencyOrNull(unit) : null,
    actualSpend: strictNumber(current["amount"]),
    forecastedSpend: strictNumber(forecast["amount"]),
    startDate: armDay(period["startDate"]),
    endDate: armDay(period["endDate"]),
  };
}

/** One page of a scope's budgets. A null reply is an empty page. */
export function budgetPage(reply: unknown): CostListPage<Budget> {
  const r = record(reply);
  const value = Array.isArray(r["value"]) ? r["value"] : [];
  const items: Budget[] = [];
  let skipped = 0;
  for (const raw of value) {
    const b = toBudget(raw);
    if (b === null) skipped += 1;
    else items.push(b);
  }
  return { items, nextCursor: skipTokenOf(r["nextLink"]), skipped };
}

/** The budget's concurrency token, as ARM wrote it. */
export function etagOf(raw: unknown): string | null {
  return textOrNull(record(raw)["eTag"]);
}

/** The writable properties of a budget reply, for a read-merge-write update. */
export function writableProperties(raw: unknown): Record<string, unknown> {
  const p = record(record(raw)["properties"]);
  const out: Record<string, unknown> = {};
  for (const k of WRITABLE_BUDGET_PROPERTIES) {
    if (p[k] !== undefined) out[k] = p[k];
  }
  return out;
}
