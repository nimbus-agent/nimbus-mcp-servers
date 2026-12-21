/**
 * AWS Cost Explorer (`aws ce`) replies in the cost kit's shapes. Pure functions over the parsed CLI
 * output, written from the API reference
 * (https://docs.aws.amazon.com/aws-cost-management/latest/APIReference/API_GetCostAndUsage.html);
 * the reply shapes are UNVERIFIED against a live account.
 */
import { isRecord } from "../../../shared/cli-json-kit.ts";
import {
  type CostGroup,
  type CostListPage,
  type CostRow,
  currencyOrNull,
  strictNumber,
  textOrNull,
  utcDay,
} from "../../../shared/cost-kit.ts";

/** The `--metrics` values one cost read may ask for. */
export const CE_METRICS = [
  "UnblendedCost",
  "AmortizedCost",
  "BlendedCost",
  "NetUnblendedCost",
  "NetAmortizedCost",
  "UsageQuantity",
  "NormalizedUsageAmount",
] as const;

/**
 * The metrics that measure usage, not money: their unit (`Hrs`, `GB`, `N/A`) is never a currency,
 * even when it is three letters.
 */
const USAGE_METRICS: ReadonlySet<string> = new Set(["UsageQuantity", "NormalizedUsageAmount"]);

/** One `--group-by` entry. */
export interface CeGroupBy {
  readonly type: "DIMENSION" | "TAG" | "COST_CATEGORY";
  readonly key: string;
}

/** The cost-row group name of a grouping: a dimension's key, `tag:<key>` or `cost_category:<key>`. */
export function ceGroupName(g: CeGroupBy): string {
  if (g.type === "TAG") return `tag:${g.key}`;
  if (g.type === "COST_CATEGORY") return `cost_category:${g.key}`;
  return g.key;
}

/**
 * The value of one group key. A TAG or COST_CATEGORY key comes back as `<key>$<value>`: the value is
 * everything after the FIRST `$` (a value may hold `$`), and an empty value is untagged (`null`).
 */
function groupValue(g: CeGroupBy, raw: string): string | null {
  if (g.type === "DIMENSION") return raw;
  const at = raw.indexOf("$");
  const value = at === -1 ? raw : raw.slice(at + 1);
  return value === "" ? null : value;
}

/** One metric value as a row's amount, currency and (for a non-currency unit) unit. */
function metricOf(
  metrics: unknown,
  metric: string,
): { amount: number; currency: string | null; unit: string | null } | null {
  const m = isRecord(metrics) ? metrics[metric] : undefined;
  if (!isRecord(m)) return null;
  const amount = strictNumber(m["Amount"]);
  if (amount === null) return null;
  const unit = textOrNull(m["Unit"]);
  const currency = USAGE_METRICS.has(metric) ? null : currencyOrNull(unit);
  return { amount, currency, unit: currency === null ? unit : null };
}

function rowOf(
  date: string,
  attributes: Record<string, string>,
  value: { amount: number; currency: string | null; unit: string | null },
  groups: CostGroup[],
): CostRow {
  return {
    date,
    amount: value.amount,
    currency: value.currency,
    groups,
    attributes: value.unit === null ? attributes : { ...attributes, unit: value.unit },
  };
}

/**
 * The rows of one `aws ce get-cost-and-usage` page: one per period and group, in the grouping order
 * (or one per period, from `Total`, when there is no group-by). A period whose start does not parse,
 * a group whose keys do not match the grouping, or an amount that is not a finite number is skipped
 * and counted, never read as 0.
 */
export function ceCostRows(
  reply: unknown,
  metric: string,
  groupBy: readonly CeGroupBy[],
): CostListPage<CostRow> {
  if (!isRecord(reply) || !Array.isArray(reply["ResultsByTime"])) {
    throw new Error("unexpected reply from aws ce get-cost-and-usage");
  }
  const items: CostRow[] = [];
  let skipped = 0;
  for (const p of reply["ResultsByTime"]) {
    const time = isRecord(p) && isRecord(p["TimePeriod"]) ? p["TimePeriod"] : undefined;
    const date = utcDay(time?.["Start"]);
    if (!isRecord(p) || date === null) {
      skipped += 1;
      continue;
    }
    const attributes: Record<string, string> = { estimated: String(p["Estimated"] === true) };
    const end = textOrNull(time?.["End"]);
    if (end !== null) attributes["end"] = end;
    if (groupBy.length === 0) {
      const value = metricOf(p["Total"], metric);
      if (value === null) skipped += 1;
      else items.push(rowOf(date, attributes, value, []));
      continue;
    }
    for (const g of Array.isArray(p["Groups"]) ? p["Groups"] : []) {
      const keys = isRecord(g) ? g["Keys"] : undefined;
      const value = isRecord(g) ? metricOf(g["Metrics"], metric) : null;
      if (
        !Array.isArray(keys) ||
        keys.length !== groupBy.length ||
        !keys.every((k) => typeof k === "string") ||
        value === null
      ) {
        skipped += 1;
        continue;
      }
      const groups = groupBy.map((gb, i) => ({
        name: ceGroupName(gb),
        value: groupValue(gb, keys[i] as string),
      }));
      items.push(rowOf(date, attributes, value, groups));
    }
  }
  return { items, nextCursor: textOrNull(reply["NextPageToken"]), skipped };
}
