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

/** One budget alert as a tool takes it. */
export interface BudgetAlert {
  readonly threshold: number;
  readonly thresholdType?: "Actual" | "Forecasted" | undefined;
  readonly operator?: "GreaterThan" | "GreaterThanOrEqualTo" | undefined;
  readonly contactEmails?: readonly string[] | undefined;
  readonly contactGroups?: readonly string[] | undefined;
}

export interface BudgetChange {
  readonly scope: string;
  readonly amount?: number | undefined;
  readonly timeGrain?: string | undefined;
  readonly startDate?: string | undefined;
  readonly endDate?: string | undefined;
  readonly alerts?: readonly BudgetAlert[] | undefined;
}

/** The earliest start the Consumption API accepts. */
export const EARLIEST_BUDGET_START = "2017-06-01";

const alertKey = (a: BudgetAlert): string =>
  `${a.thresholdType ?? "Actual"}_${a.operator ?? "GreaterThan"}_${String(a.threshold)}`;

/** True for a subscription or resource-group scope, the only ones an action group may alert at. */
function takesActionGroups(scope: string): boolean {
  return /^\/subscriptions\/[^/]+(?:\/resourceGroups\/[^/]+)?$/i.test(scope);
}

/**
 * Every cross-field rule of a budget write, as a refusal message, or undefined. Called both by
 * `refuseBefore` (standalone, before the prompt) and by the handler (gateway mode never calls
 * `refuseBefore`), so the two cannot drift.
 */
export function budgetRefusal(c: BudgetChange, kind: "create" | "update"): string | undefined {
  if (
    kind === "update" &&
    c.amount === undefined &&
    c.timeGrain === undefined &&
    c.endDate === undefined &&
    c.alerts === undefined
  ) {
    return "nothing to change: give amount, timeGrain, endDate or alerts";
  }
  if (c.startDate !== undefined && c.startDate < EARLIEST_BUDGET_START) {
    return `a budget cannot start before ${EARLIEST_BUDGET_START}`;
  }
  if (c.startDate !== undefined && c.endDate !== undefined && c.endDate <= c.startDate) {
    return "the end date must be after the start date";
  }
  const keys = new Set<string>();
  for (const a of c.alerts ?? []) {
    const key = alertKey(a);
    if (keys.has(key)) return `two alerts have the same type, operator and threshold (${key})`;
    keys.add(key);
    const emails = a.contactEmails?.length ?? 0;
    const groups = a.contactGroups?.length ?? 0;
    if (emails + groups === 0) return `alert ${key} needs an email or an action group`;
    if (groups > 0 && !takesActionGroups(c.scope)) {
      return "action groups can alert only at a subscription or resource group scope";
    }
  }
  return undefined;
}

/** The alerts as the API's map, keyed `<thresholdType>_<operator>_<threshold>`. */
export function notificationsMap(alerts: readonly BudgetAlert[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const a of alerts) {
    out[alertKey(a)] = {
      enabled: true,
      operator: a.operator ?? "GreaterThan",
      threshold: a.threshold,
      thresholdType: a.thresholdType ?? "Actual",
      contactEmails: [...(a.contactEmails ?? [])],
      contactGroups: [...(a.contactGroups ?? [])],
    };
  }
  return out;
}

const armTime = (day: string): string => `${day}T00:00:00Z`;

/** The PUT body of a new Cost budget. */
export function createBudgetBody(
  c: BudgetChange & { amount: number; timeGrain: string; startDate: string },
): unknown {
  return {
    properties: {
      category: "Cost",
      amount: c.amount,
      timeGrain: c.timeGrain,
      timePeriod: {
        startDate: armTime(c.startDate),
        ...(c.endDate === undefined ? {} : { endDate: armTime(c.endDate) }),
      },
      ...(c.alerts === undefined ? {} : { notifications: notificationsMap(c.alerts) }),
    },
  };
}

/**
 * The PUT body of an update: the read budget's writable properties with the change merged in, and
 * its eTag (when it had one), so a budget edited since the read is refused rather than overwritten.
 */
export function updatedBudgetBody(current: unknown, c: BudgetChange): unknown {
  const properties = writableProperties(current);
  if (c.amount !== undefined) properties["amount"] = c.amount;
  if (c.timeGrain !== undefined) properties["timeGrain"] = c.timeGrain;
  if (c.endDate !== undefined) {
    properties["timePeriod"] = { ...record(properties["timePeriod"]), endDate: armTime(c.endDate) };
  }
  if (c.alerts !== undefined) properties["notifications"] = notificationsMap(c.alerts);
  const etag = etagOf(current);
  return etag === null ? { properties } : { eTag: etag, properties };
}
