import { type CostGroup, type CostRow, strictNumber, utcDay } from "../../../shared/cost-kit.ts";
import { asRecord } from "../../../shared/search-filter.ts";

/**
 * The cost kit's name for a CloudZero dimension: the dimension id as CloudZero writes it, except a
 * `Tag:<key>` dimension, which becomes `tag:<key>` (the kit's tag convention).
 */
export function groupName(dimension: string): string {
  return dimension.startsWith("Tag:") ? `tag:${dimension.slice(4)}` : dimension;
}

/**
 * One `GET /v2/billing/costs` row as a cost row, or null when its day or amount cannot be read
 * (never a zero). CloudZero returns one property per `group_by` dimension beside `usage_date` and
 * `cost`; a dimension the row does not carry is `null`. The amount is in the organization's billing
 * currency, which the reply does not name, so `currency` is null.
 */
export function cloudzeroCostRow(raw: unknown, groupBy: readonly string[]): CostRow | null {
  const record = asRecord(raw);
  if (record === undefined) return null;
  const date = utcDay(record["usage_date"]);
  const amount = strictNumber(record["cost"]);
  if (date === null || amount === null) return null;
  const groups: CostGroup[] = groupBy.map((dimension) => {
    const value = record[dimension];
    return { name: groupName(dimension), value: typeof value === "string" ? value : null };
  });
  const projected = strictNumber(record["projected_row_count"]);
  return {
    date,
    amount,
    currency: null,
    groups,
    ...(projected === null ? {} : { usage: { projectedRowCount: projected } }),
  };
}
