/** What cost, anomaly and budget calls share: dimensions, filters, metrics and the time window. */

import { z } from "zod";
import { hasControlChar } from "../../../shared/control-chars.ts";
import {
  type CostGroup,
  cliDay,
  cliEndDay,
  costWindow,
  MAX_EPOCH_MS,
  textOrNull,
} from "../../../shared/cost-kit.ts";
import { at } from "../../../shared/json-reply.ts";

export const METRICS = [
  "cost_amortized_unblended_adj",
  "cost_nonamortized_unblended_adj",
  "cost_amortized_blended_adj",
  "cost_nonamortized_blended_adj",
  "BilledCost",
  "ModifiedBilledCost",
  "EffectiveCost",
  "ModifiedEffectiveCost",
] as const;
export type Metric = (typeof METRICS)[number];
export const DEFAULT_METRIC: Metric = "cost_amortized_unblended_adj";

const DIMENSION = "[A-Za-z][A-Za-z0-9_.:-]{0,127}";
const DIMENSION_MESSAGE =
  "a dimension id from flexera_cost_dimension_list: letters, digits, '_', '.', ':' and '-' only";

export const dimensionArg = z.string().regex(new RegExp(`^${DIMENSION}$`), DIMENSION_MESSAGE);
/** A dimension value as the bill holds it. */
export const valueArg = z
  .string()
  .max(512)
  .refine((s) => !hasControlChar(s), { message: "a value has no control characters" });

const distinct = (names: readonly string[]) =>
  new Set(names.map(dimensionId)).size === names.length;

export const dimensionsArg = (max: number) =>
  z.array(dimensionArg).max(max).refine(distinct, { message: "each dimension once" });

export const filtersArg = z.record(
  z
    .string()
    .regex(new RegExp(`^!?${DIMENSION}$`), DIMENSION_MESSAGE)
    .refine((key) => !/^!?billing_center_id$/.test(key), {
      message: "Flexera cannot filter by billing_center_id",
    }),
  z.array(valueArg).min(1).max(50),
);
export type Filters = z.infer<typeof filtersArg>;

export const billingCenterIdsArg = z
  .array(z.string().regex(/^[A-Za-z0-9_-]{1,128}$/, "an id from flexera_billing_center_list"))
  .min(1)
  .max(200);

export const epochMsArg = z.number().int().min(0).max(MAX_EPOCH_MS);

/** A dimension as Flexera names it: a tag may be given as the `tag:<key>` a cost row shows. */
export function dimensionId(name: string): string {
  return name.startsWith("tag:") ? `tag_${name.slice(4)}` : name;
}

/** The reverse: Flexera's `tag_<key>` as the cost kit names a tag. */
function groupName(id: string): string {
  return id.startsWith("tag_") ? `tag:${id.slice(4)}` : id;
}

/** A row's groups, in the order asked for. */
export function groupsOf(dimensions: unknown, ids: readonly string[]): CostGroup[] {
  return ids.map((id) => ({
    name: groupName(id),
    value: textOrNull(at(dimensions, [id])),
  }));
}

export type FlexeraFilter =
  | { readonly type: "equal"; readonly dimension: string; readonly value: string }
  | { readonly type: "not"; readonly expression: FlexeraFilter }
  | { readonly type: "and" | "or"; readonly expressions: readonly FlexeraFilter[] };

/** One expression, or several joined by `type`. */
function joined(type: "and" | "or", expressions: readonly FlexeraFilter[]): FlexeraFilter {
  const [only] = expressions;
  return expressions.length === 1 && only !== undefined ? only : { type, expressions };
}

/** The filter in Flexera's form: the values of a key are alternatives, and every key must hold. */
export function flexeraFilter(filters: Filters | undefined): FlexeraFilter | undefined {
  const terms = Object.entries(filters ?? {}).map(([key, values]): FlexeraFilter => {
    const excluded = key.startsWith("!");
    const dimension = dimensionId(excluded ? key.slice(1) : key);
    const any = joined(
      "or",
      values.map((value) => ({ type: "equal", dimension, value })),
    );
    return excluded ? { type: "not", expression: any } : any;
  });
  return terms.length === 0 ? undefined : joined("and", terms);
}

export const GRANULARITIES = ["day", "month"] as const;
export type Granularity = (typeof GRANULARITIES)[number];

/** The most days a daily query may cover, and the most months a monthly one may. */
const MAX_DAYS = 31;
export const MAX_MONTHS = 24;
const DEFAULT_DAYS = 30;
const DEFAULT_MONTHS = 12;

export interface QueryWindow {
  /** The first day or month. */
  readonly from: string;
  /** The day or month after the last. */
  readonly to: string;
}

/** `YYYY-MM`, `count` months after the month `month` names. */
export function addMonths(month: string, count: number): string {
  const [year, index] = [Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1];
  return cliDay(Date.UTC(year, index + count, 1)).slice(0, 7);
}

/** The days a query covers: every UTC day the window touches. */
export function dayWindow(
  sinceMs: number | undefined,
  untilMs: number | undefined,
  nowMs: number,
): QueryWindow {
  const { startMs, endMs } = costWindow(sinceMs, untilMs, nowMs, {
    defaultDays: DEFAULT_DAYS,
    maxDays: MAX_DAYS,
  });
  return { from: cliDay(startMs ?? 0), to: cliEndDay(endMs) };
}

/** The months a query covers: every UTC month the window touches. */
export function monthWindow(
  sinceMs: number | undefined,
  untilMs: number | undefined,
  nowMs: number,
): QueryWindow {
  const { startMs, endMs } = costWindow(sinceMs, untilMs, nowMs, { defaultDays: null });
  const last = cliDay(Math.max(0, endMs - 1)).slice(0, 7);
  const from = startMs === null ? addMonths(last, 1 - DEFAULT_MONTHS) : cliDay(startMs).slice(0, 7);
  if (addMonths(from, MAX_MONTHS) <= last) {
    throw new Error(`the window may not touch more than ${String(MAX_MONTHS)} months`);
  }
  return { from, to: addMonths(last, 1) };
}
