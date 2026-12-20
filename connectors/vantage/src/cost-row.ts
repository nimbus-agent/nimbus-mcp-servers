import {
  type CostGroup,
  type CostRow,
  currencyOrNull,
  strictNumber,
  utcDay,
} from "../../../shared/cost-kit.ts";

/**
 * One Vantage `GET /v2/costs` row as the cost kit's {@link CostRow}.
 *
 * The gateway indexes these rows as cost series whose identity is a hash of the dimension names and
 * values, in order. The selection and order below therefore reproduce, exactly, the reading the
 * gateway's `vantage-cost-mapping.ts` and `vantage-cost-tags.ts` applied to the raw row before the
 * cost kit existed; a change here moves users' series. Values are passed whole: the gateway cuts
 * and escapes them itself.
 *
 * The tag shape was verified against one live account's reply (2026-11-25, groupings
 * `provider,service,tag:owner,tag:repo`, `date_bin=day`):
 * - `tags` is an array of `"<key>:<value>"` strings, one per tag grouping, in the order the
 *   groupings were requested: `["owner:acme", "repo:web"]`.
 * - A row without that tag carries `"<key>:"` (an empty value).
 * - `tag` (a string) is the value of the FIRST tag grouping only; the published OpenAPI file marks
 *   it deprecated. It is read only when `tags` is absent.
 *
 * A tag key can hold a colon (`aws:cloudformation:stack-name`), so entries are matched by a
 * requested key's own `<key>:` prefix, never split on the first colon. When the array lines up with
 * the requested keys entry for entry, each entry belongs to its position; otherwise each entry goes
 * to the LONGEST requested key whose prefix it carries.
 *
 * With no `tag:` grouping requested (a saved report's own groupings), the raw `tag` string is an
 * ordinary dimension named `tag`, as it always was.
 */

/** The grouping the connector sends when neither a saved report nor VANTAGE_GROUP_BY names one. */
export const VANTAGE_DEFAULT_GROUP_BY: readonly string[] = ["provider", "service", "account_id"];

const TAG_PREFIX = "tag:";

/** Fields of a cost row that are measurements or dates, never dimensions. */
const CORE_FIELDS: ReadonlySet<string> = new Set(["accrued_at", "amount", "currency"]);

/**
 * The grouping the rows are ordered by: VANTAGE_GROUP_BY (trimmed, empties dropped) when set; else,
 * with no saved report, the default the connector sends; else none (the saved report's own).
 */
export function effectiveGroupBy(envGroupBy: string, reportToken: string): readonly string[] {
  const fromEnv = envGroupBy
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
  if (fromEnv.length > 0) {
    return fromEnv;
  }
  return reportToken === "" ? VANTAGE_DEFAULT_GROUP_BY : [];
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function isMetricField(name: string): boolean {
  return CORE_FIELDS.has(name) || name.endsWith("_cost") || name.endsWith("_amount");
}

/** Code-unit order: deterministic on every machine, unlike a locale compare. */
function compareNames(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

function requestedTagKeys(groupBy: readonly string[]): string[] {
  const keys: string[] = [];
  for (const name of groupBy) {
    if (name.startsWith(TAG_PREFIX) && name.length > TAG_PREFIX.length) {
      const key = name.slice(TAG_PREFIX.length);
      if (!keys.includes(key)) keys.push(key);
    }
  }
  return keys;
}

function valueAfter(entry: string, key: string): string | null {
  const v = entry.slice(key.length + 1);
  return v === "" ? null : v;
}

function linesUp(entries: readonly string[], keys: readonly string[]): boolean {
  return entries.length === keys.length && keys.every((k, i) => entries[i]?.startsWith(`${k}:`));
}

function longestKeyOf(entry: string, keys: readonly string[]): string | undefined {
  let best: string | undefined;
  for (const key of keys) {
    if (entry.startsWith(`${key}:`) && (best === undefined || key.length > best.length)) best = key;
  }
  return best;
}

/** `{ "tag:<key>": value | null }` for every requested tag key, or undefined when none is requested. */
function tagDimensions(
  row: Readonly<Record<string, unknown>>,
  groupBy: readonly string[],
): Map<string, string | null> | undefined {
  const keys = requestedTagKeys(groupBy);
  if (keys.length === 0) {
    return undefined;
  }
  const dims = new Map<string, string | null>(keys.map((k) => [`${TAG_PREFIX}${k}`, null]));
  const raw = row["tags"];
  if (Array.isArray(raw)) {
    const entries = raw.filter((e): e is string => typeof e === "string");
    if (linesUp(entries, keys)) {
      keys.forEach((key, i) => {
        dims.set(`${TAG_PREFIX}${key}`, valueAfter(entries[i] ?? "", key));
      });
      return dims;
    }
    const filled = new Set<string>();
    for (const entry of entries) {
      const key = longestKeyOf(entry, keys);
      if (key === undefined || filled.has(key)) continue;
      filled.add(key);
      dims.set(`${TAG_PREFIX}${key}`, valueAfter(entry, key));
    }
    return dims;
  }
  const single = row["tag"];
  const first = keys[0];
  if (first !== undefined && typeof single === "string" && single !== "") {
    dims.set(`${TAG_PREFIX}${first}`, single);
  }
  return dims;
}

/** The row's dimensions: the requested grouping first (as listed), then the rest by code unit. */
function groupsOf(row: Record<string, unknown>, groupBy: readonly string[]): CostGroup[] {
  const tags = tagDimensions(row, groupBy);
  const values = new Map<string, string | null>();
  for (const [name, value] of Object.entries(row)) {
    // A requested tag consumes the raw `tag` and `tags` fields: they are never dimensions then.
    if (tags !== undefined && (name === "tag" || name === "tags")) continue;
    if (
      typeof value === "string" &&
      value !== "" &&
      (name.startsWith(TAG_PREFIX) || !isMetricField(name))
    ) {
      values.set(name, value);
    }
  }
  for (const [name, value] of tags ?? []) {
    values.set(name, value);
  }
  const ordered = groupBy.filter((name, i) => values.has(name) && groupBy.indexOf(name) === i);
  const rest = [...values.keys()].filter((name) => !ordered.includes(name)).sort(compareNames);
  return [...ordered, ...rest].map((name) => ({ name, value: values.get(name) ?? null }));
}

/** Numeric `*_cost` / `*_amount` siblings that are not tags. */
function breakdownOf(row: Record<string, unknown>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [name, value] of Object.entries(row)) {
    if (name.startsWith(TAG_PREFIX) || CORE_FIELDS.has(name)) continue;
    if (!name.endsWith("_cost") && !name.endsWith("_amount")) continue;
    const n = strictNumber(value);
    if (n !== null) out[name] = n;
  }
  return out;
}

/** One raw cost row as a {@link CostRow}, or null when it has no usable day or amount. */
export function vantageCostRow(raw: unknown, groupBy: readonly string[]): CostRow | null {
  const row = asRecord(raw);
  if (row === undefined) {
    return null;
  }
  const date = utcDay(row["accrued_at"]);
  const amount = strictNumber(row["amount"]);
  if (date === null || amount === null) {
    return null;
  }
  const breakdown = breakdownOf(row);
  return {
    date,
    amount,
    currency: currencyOrNull(row["currency"]),
    groups: groupsOf(row, groupBy),
    ...(Object.keys(breakdown).length > 0 ? { breakdown } : {}),
  };
}
