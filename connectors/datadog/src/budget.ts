import { type Budget, cliDay, finiteNumber, textOrNull } from "../../../shared/cost-kit.ts";
import { asRecord } from "../../../shared/search-filter.ts";
import {
  at,
  type DatadogClient,
  datadogStatus,
  orNotFound,
  requiredList,
  requiredObject,
  withQuery,
} from "./client.ts";

export const BUDGET_PATH = "/api/v2/cost/budget";

export interface DatadogBudgetEntry {
  /** `YYYY-MM`. */
  readonly month: string;
  readonly amount: number | null;
  /** Null when Datadog sent tags that could not be read. */
  readonly tags: Readonly<Record<string, string>> | null;
  readonly actual: number | null;
  readonly forecast: number | null;
}

export type DatadogBudget = Budget & {
  readonly id: string;
  readonly metricsQuery: string | null;
  readonly startMonth: string | null;
  readonly endMonth: string | null;
  readonly totalAmount: number | null;
  readonly entries: readonly DatadogBudgetEntry[];
  /** Entries whose month could not be read. */
  readonly entriesSkipped: number;
  /** Why Datadog could not read the budget's spend, when it says. */
  readonly costError: string | null;
};

/** Datadog's `YYYYMM` number as `YYYY-MM`, or null when it is not a month. */
export function monthText(value: unknown): string | null {
  if (typeof value !== "number" || !/^\d{4}(0[1-9]|1[0-2])$/.test(String(value))) return null;
  const digits = String(value);
  return `${digits.slice(0, 4)}-${digits.slice(4)}`;
}

/** `YYYY-MM` as Datadog's `YYYYMM` number. */
export function monthNumber(month: string): number {
  return Number(month.replace("-", ""));
}

/** An entry's tags, or null when `tag_filters` is there and cannot be read whole. */
export function entryTags(entry: unknown): Record<string, string> | null {
  const filters = at(entry, ["tag_filters"]);
  if (filters === undefined || filters === null) return {};
  if (!Array.isArray(filters)) return null;
  const tags: Record<string, string> = {};
  for (const filter of filters) {
    const key = textOrNull(at(filter, ["tag_key"]));
    const value = at(filter, ["tag_value"]);
    if (key === null || typeof value !== "string" || Object.hasOwn(tags, key)) return null;
    tags[key] = value;
  }
  return tags;
}

function budgetEntry(raw: unknown): DatadogBudgetEntry | null {
  const month = monthText(at(raw, ["month"]));
  if (month === null) return null;
  return {
    month,
    amount: finiteNumber(at(raw, ["amount"])),
    tags: entryTags(raw),
    actual: finiteNumber(at(raw, ["costs", "actual"])),
    forecast: finiteNumber(at(raw, ["costs", "forecast"])),
  };
}

/** What the entries of `month` add up to, or null when there are none or one cannot be read. */
function monthLimit(entries: readonly DatadogBudgetEntry[], month: string): number | null {
  const amounts = entries.filter((e) => e.month === month).map((e) => e.amount);
  if (amounts.length === 0) return null;
  let sum = 0;
  for (const amount of amounts) {
    if (amount === null) return null;
    sum += amount;
  }
  return sum;
}

/** The last day of `YYYY-MM`. */
function lastDay(month: string): string {
  return cliDay(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0));
}

/** A raw budget, or null when it has no id or name. Who made it, and where, is left out. */
export function datadogBudget(raw: unknown, meta: unknown, nowMs: number): DatadogBudget | null {
  const id = textOrNull(at(raw, ["id"]));
  const a = asRecord(at(raw, ["attributes"]));
  const name = textOrNull(a?.["name"]);
  if (a === undefined || id === null || name === null) return null;
  const rawEntries = Array.isArray(a["entries"]) ? a["entries"] : [];
  const entries = rawEntries.map(budgetEntry).filter((e) => e !== null);
  const startMonth = monthText(a["start_month"]);
  const endMonth = monthText(a["end_month"]);
  return {
    id,
    name,
    type: "COST",
    period: "MONTHLY",
    limit: monthLimit(entries, cliDay(nowMs).slice(0, 7)),
    unit: textOrNull(at(a, ["costs_unit", "name"])),
    currency: null,
    actualSpend: finiteNumber(at(a, ["costs", "actual"])),
    forecastedSpend: finiteNumber(at(a, ["costs", "forecast"])),
    startDate: startMonth === null ? null : `${startMonth}-01`,
    endDate: endMonth === null ? null : lastDay(endMonth),
    metricsQuery: textOrNull(a["metrics_query"]),
    startMonth,
    endMonth,
    totalAmount: finiteNumber(a["total_amount"]),
    entries,
    entriesSkipped: rawEntries.length - entries.length,
    costError: textOrNull(at(meta, ["error"])),
  };
}

export interface RawBudget {
  readonly raw: Record<string, unknown>;
  readonly meta: unknown;
}

/** The raw budget with `id`, or "no Datadog budget <id>". */
export async function readBudget(
  client: DatadogClient,
  id: string,
  params: URLSearchParams = new URLSearchParams(),
): Promise<RawBudget> {
  const root = await orNotFound(
    () => client.get(withQuery(`${BUDGET_PATH}/${encodeURIComponent(id)}`, params)),
    `no Datadog budget ${id}`,
  );
  return {
    raw: requiredObject(root, ["data"], `${BUDGET_PATH}/{budgetId}`),
    meta: at(root, ["meta"]),
  };
}

/** `source`'s own `keys`, those it has. */
function pick(source: unknown, keys: readonly string[]): Record<string, unknown> {
  const from = asRecord(source) ?? {};
  return Object.fromEntries(keys.filter((k) => from[k] !== undefined).map((k) => [k, from[k]]));
}

const ENTRY_KEYS = ["month", "amount", "tag_filters"];

/**
 * The entries of the budget's custom forecast, which a delete takes with it: null when it has none.
 * A failed read is recorded as one, and does not lose the record of the budget beside it.
 */
export async function forecastPreState(client: DatadogClient, id: string): Promise<unknown> {
  try {
    const root = await client.get(`${BUDGET_PATH}/${encodeURIComponent(id)}/custom-forecast`);
    const entries = requiredList(
      root,
      ["data", "attributes", "entries"],
      `${BUDGET_PATH}/{budgetId}/custom-forecast`,
    );
    return entries.map((e) => pick(e, ENTRY_KEYS));
  } catch (err) {
    if (datadogStatus(err) === 404) return null;
    return { captureFailed: err instanceof Error ? err.message : String(err) };
  }
}

/** What a restore of the budget needs, as Datadog wrote it: no person, organization or spend. */
export function budgetPreState(raw: Record<string, unknown>): Record<string, unknown> {
  const attributes = asRecord(raw["attributes"]) ?? {};
  const entries = attributes["entries"];
  return {
    ...pick(raw, ["id"]),
    ...pick(attributes, [
      "name",
      "metrics_query",
      "tags",
      "start_month",
      "end_month",
      "total_amount",
    ]),
    ...(Array.isArray(entries) ? { entries: entries.map((e) => pick(e, ENTRY_KEYS)) } : {}),
  };
}
