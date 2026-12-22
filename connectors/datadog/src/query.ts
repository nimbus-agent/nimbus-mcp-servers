import { z } from "zod";
import { hasControlChar } from "../../../shared/control-chars.ts";

/**
 * Datadog cost query text, built only from checked parts: the model never supplies a query. Each
 * piece is documented (`key:"value"`, `OR` in parentheses, `AND`, a leading `!`); the combination
 * is UNVERIFIED against a live account.
 */

const TAG_KEY = /^[A-Za-z][A-Za-z0-9_./-]{0,199}$/;
const FILTER_KEY = /^!?[A-Za-z][A-Za-z0-9_./-]{0,199}$/;

export const tagKeyArg = z
  .string()
  .regex(TAG_KEY, "a Datadog tag key such as service, team or aws_product");

/** Up to `max` tag keys to group by, each once. */
export const groupByArg = (max: number) =>
  z
    .array(tagKeyArg)
    .max(max)
    .refine((keys) => new Set(keys).size === keys.length, "groupBy names a tag key twice");

/**
 * A tag value goes between double quotes, so `"` and `\` are refused with the control characters;
 * `*` is a wildcard to Datadog, and a filter here means exactly the values it names.
 */
export const tagValueArg = z
  .string()
  .min(1)
  .max(200)
  .refine(
    (s) => !hasControlChar(s) && !/["\\*]/.test(s),
    "a tag value without control characters, double quotes, backslashes or '*'",
  );

export type CostFilters = Readonly<Record<string, readonly string[]>>;

/** Tag key to the values to keep (or, for a `!` key, to leave out): 0 to 10 keys. */
export const filtersArg = z
  .record(
    z.string().regex(FILTER_KEY, "a Datadog tag key, optionally negated with a leading '!'"),
    z.array(tagValueArg).min(1).max(50),
  )
  .refine((r) => Object.keys(r).length <= 10, "filters takes at most 10 tag keys");

/** `metric{filters} by {keys}`: the form a budget's `metrics_query` takes. */
export function costScope(
  metric: string,
  filters: CostFilters,
  groupBy: readonly string[],
): string {
  const terms: string[] = [];
  for (const [key, values] of Object.entries(filters)) {
    const each = values.map((v) => `${key}:"${v}"`);
    if (key.startsWith("!")) terms.push(...each);
    else terms.push(`(${each.join(" OR ")})`);
  }
  const by = groupBy.length === 0 ? "" : ` by {${groupBy.join(",")}}`;
  return `${metric}{${terms.length === 0 ? "*" : terms.join(" AND ")}}${by}`;
}

/** {@link costScope}, summed per UTC day. */
export function dailyCostQuery(
  metric: string,
  filters: CostFilters,
  groupBy: readonly string[],
): string {
  return `sum:${costScope(metric, filters, groupBy)}.rollup(sum, daily)`;
}
