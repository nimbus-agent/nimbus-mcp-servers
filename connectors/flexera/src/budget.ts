/** Flexera budgets: the shared shape, and the change of a stored one. */

import { z } from "zod";
import {
  type Budget,
  cliDay,
  finiteNumber,
  lastDayOfMonth,
  monthTotal,
  textOrNull,
} from "../../../shared/cost-kit.ts";
import { at, listOrEmpty, pick, strings } from "../../../shared/json-reply.ts";
import { asRecord } from "../../../shared/search-filter.ts";
import { type FlexeraClient, orNotFound } from "./client.ts";

export const budgetIdArg = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,128}$/, "a budget id from flexera_budget_list");

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
export const monthArg = z.string().regex(MONTH, "a month as YYYY-MM");

/** Flexera's own limit. */
export const MAX_SEGMENTS = 2000;
const SHOWN_SEGMENTS = 200;

export const budgetPath = (id: string) => `/budgets/${encodeURIComponent(id)}`;

/** One budget as Flexera wrote it. */
export async function readBudget(
  client: FlexeraClient,
  id: string,
): Promise<Record<string, unknown>> {
  const { data } = await orNotFound(
    () => client.read({ service: "finops-analytics", path: budgetPath(id) }),
    `no Flexera budget ${id}`,
  );
  const budget = asRecord(data);
  if (budget === undefined || budget["id"] !== id) {
    throw new Error(`Flexera's reply is not budget ${id}`);
  }
  return budget;
}

/** The months of a budget, first and last, whatever order they are stored in. */
function ends(raw: unknown): { first: string | null; last: string | null } {
  const months = strings(at(raw, ["yearMonths"]))
    .filter((m) => MONTH.test(m))
    .sort((a, b) => a.localeCompare(b));
  return { first: months[0] ?? null, last: months.at(-1) ?? null };
}

/** What the list says of a budget, or null without an id or name. Never who made it. */
export function budgetSummary(raw: unknown) {
  const id = textOrNull(at(raw, ["id"]));
  const name = textOrNull(at(raw, ["name"]));
  if (id === null || name === null) return null;
  const { first, last } = ends(raw);
  return {
    id,
    name,
    metric: textOrNull(at(raw, ["metric"])),
    dimensions: strings(at(raw, ["dimensions"])),
    startMonth: first,
    endMonth: last,
  };
}

const amountsOf = (value: unknown) =>
  Array.isArray(value) ? value.map((amount) => finiteNumber(amount)) : null;

/** The whole budget. An amount that cannot be read is null, and then so is a total that needs it. */
export function flexeraBudget(
  raw: Record<string, unknown>,
  currency: string | null,
  nowMs: number,
) {
  const months = strings(raw["yearMonths"]);
  const segments = listOrEmpty(raw["segments"]).map((segment) => ({
    dimensionValues: strings(at(segment, ["dimensionValues"])),
    budgetAmounts: amountsOf(at(segment, ["budgetAmounts"])),
    forecastAmounts: amountsOf(at(segment, ["forecastAmounts"])),
  }));
  const entries = segments.flatMap((segment) =>
    months.map((month, i) => ({ month, amount: segment.budgetAmounts?.[i] ?? null })),
  );
  const { first, last } = ends(raw);
  const shared: Budget = {
    name: textOrNull(raw["name"]) ?? "",
    type: null,
    period: "MONTHLY",
    limit: monthTotal(entries, cliDay(nowMs).slice(0, 7)),
    unit: null,
    currency,
    actualSpend: null,
    forecastedSpend: null,
    startDate: first === null ? null : `${first}-01`,
    endDate: last === null ? null : lastDayOfMonth(last),
  };
  return {
    id: textOrNull(raw["id"]),
    ...shared,
    metric: textOrNull(raw["metric"]),
    dimensions: strings(raw["dimensions"]),
    yearMonths: months,
    filter: raw["filter"] ?? null,
    segments: segments.slice(0, SHOWN_SEGMENTS),
    segmentsLeftOut: Math.max(0, segments.length - SHOWN_SEGMENTS),
  };
}

/** What a restore of the budget needs, as Flexera wrote it: no person. */
export function budgetPreState(raw: Record<string, unknown>): Record<string, unknown> {
  return pick(raw, ["id", "name", "metric", "dimensions", "yearMonths", "segments", "filter"]);
}

export interface Segment {
  readonly dimensionValues: readonly string[];
  readonly budgetAmounts: readonly number[];
  readonly forecastAmounts?: readonly number[] | undefined;
}

const keyOf = (dimensionValues: readonly string[]) => JSON.stringify(dimensionValues);

const allDistinct = (values: readonly string[]) => new Set(values).size === values.length;

/** Why the segments do not fit the budget's dimensions and months, or undefined. */
export function segmentsRefusal(
  segments: readonly Segment[],
  dimensions: readonly string[],
  yearMonths: readonly string[],
): string | undefined {
  if (segments.some((s) => s.dimensionValues.length !== dimensions.length)) {
    return "a segment needs one value per dimension, in the order of dimensions";
  }
  const fits = (amounts: readonly number[] | undefined) =>
    amounts === undefined || amounts.length === yearMonths.length;
  if (segments.some((s) => !fits(s.budgetAmounts) || !fits(s.forecastAmounts))) {
    return "a segment needs one amount per month, in the order of yearMonths";
  }
  if (!allDistinct(segments.map((s) => keyOf(s.dimensionValues)))) {
    return "a segment is given twice";
  }
  return undefined;
}

export interface AmountChange {
  readonly dimensionValues: readonly string[];
  readonly month: string;
  readonly amount: number;
}

export interface BudgetChange {
  readonly name?: string | undefined;
  readonly amounts?: readonly AmountChange[] | undefined;
}

/** Why a change is refused whatever the budget holds, or undefined. */
export function changeRefusal({ name, amounts }: BudgetChange): string | undefined {
  if (name === undefined && amounts === undefined) return "give a name or amounts";
  const keys = (amounts ?? []).map((a) => keyOf([a.month, ...a.dimensionValues]));
  return allDistinct(keys) ? undefined : "a month of a segment is given twice";
}

const storedAmounts = z.array(z.number());
/** A stored budget whole enough to send back. What else it holds is kept. */
const storedBudget = z.looseObject({
  name: z.string().min(1),
  metric: z.string().min(1),
  dimensions: z.array(z.string()),
  yearMonths: z.array(z.string().regex(MONTH)).refine(allDistinct),
  segments: z.array(
    z.looseObject({
      dimensionValues: z.array(z.string()),
      budgetAmounts: storedAmounts,
      forecastAmounts: storedAmounts.optional(),
    }),
  ),
});

/** What Flexera sets itself, and a change does not send. */
const SERVER_FIELDS: ReadonlySet<string> = new Set([
  "kind",
  "id",
  "createdAt",
  "createdBy",
  "updatedAt",
  "updatedBy",
]);

/**
 * The whole budget to send for a change: Flexera replaces a budget with what it is sent, so
 * everything it stored goes back, and a budget that cannot be read exactly is not written at all.
 */
export function changedBudget(raw: unknown, change: BudgetChange): Record<string, unknown> {
  const stored = storedBudget.safeParse(withoutNulls(raw));
  if (
    !stored.success ||
    segmentsRefusal(stored.data.segments, stored.data.dimensions, stored.data.yearMonths) !==
      undefined
  ) {
    throw new Error("the stored Flexera budget cannot be read exactly, so it was not changed");
  }
  const { dimensions, yearMonths, segments } = stored.data;
  const given = new Map<string, Map<string, number>>();
  for (const { dimensionValues, month, amount } of change.amounts ?? []) {
    if (dimensionValues.length !== dimensions.length) {
      throw new Error(`a segment needs one value per dimension: ${dimensions.join(", ")}`);
    }
    if (!yearMonths.includes(month)) throw new Error(`${month} is not a month of this budget`);
    const key = keyOf(dimensionValues);
    const months = given.get(key) ?? new Map<string, number>();
    given.set(key, months.set(month, amount));
  }
  const kept = segments.map((segment) => {
    const months = given.get(keyOf(segment.dimensionValues));
    if (months === undefined) return segment;
    const budgetAmounts = segment.budgetAmounts.map(
      (amount, i) => months.get(yearMonths[i] ?? "") ?? amount,
    );
    return { ...segment, budgetAmounts };
  });
  const known = new Set(segments.map((segment) => keyOf(segment.dimensionValues)));
  const added = [...given]
    .filter(([key]) => !known.has(key))
    .map(([key, months]) => ({
      dimensionValues: JSON.parse(key) as unknown,
      budgetAmounts: yearMonths.map((month) => {
        const amount = months.get(month);
        if (amount === undefined) {
          throw new Error(`a new segment needs an amount for every month: ${key} has no ${month}`);
        }
        return amount;
      }),
    }));
  if (kept.length + added.length > MAX_SEGMENTS) {
    throw new Error(`a budget holds at most ${String(MAX_SEGMENTS)} segments`);
  }
  const own = Object.entries(stored.data).filter(([key]) => !SERVER_FIELDS.has(key));
  return {
    ...Object.fromEntries(own),
    name: change.name ?? stored.data.name,
    segments: [...kept, ...added],
  };
}

/** A null field, of the budget or of a segment, is one Flexera does not have: it is not sent back. */
function withoutNulls(raw: unknown): unknown {
  const present = (value: unknown) =>
    Object.fromEntries(Object.entries(asRecord(value) ?? {}).filter(([, v]) => v !== null));
  const budget = present(raw);
  const segments = budget["segments"];
  return {
    ...budget,
    dimensions: budget["dimensions"] ?? [],
    ...(Array.isArray(segments) ? { segments: segments.map(present) } : {}),
  };
}
