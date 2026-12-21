/**
 * Azure Cost Management query replies as the cost kit's rows. Pure: no network.
 *
 * Reply (https://learn.microsoft.com/en-us/rest/api/cost-management/query/usage, api-version
 * 2026-06-01): `properties.columns` is `[{name, type}]` and every row of `properties.rows` is an
 * array in that order. Columns are found by NAME, as the gateway's `finops/azure-query-lines.ts`
 * does: the service decides the order. The request names its sum `Cost`; Daily adds `UsageDate`
 * (a number such as 20261103), Monthly `BillingMonth` (zone-less ISO text); the service adds
 * `Currency`. A grouping's column is named by the dimension, and a tag grouping by its key or
 * (UNVERIFIED) `Tag`, holding `key:value`; both are read.
 *
 * Nothing is guessed: a row whose cost is not a number is skipped and counted, a missing currency is
 * null, and a reply with no cost or date column is an error rather than an empty page.
 */
import {
  type CostGroup,
  type CostListPage,
  type CostRow,
  currencyOrNull,
  strictNumber,
} from "../../../shared/cost-kit.ts";
import { skipTokenOf } from "./arm.ts";
import { armDay } from "./arm-paths.ts";

export const QUERY_API_VERSION = "2026-06-01";
export const QUERY_TYPES = ["ActualCost", "AmortizedCost"] as const;
export const QUERY_GRANULARITIES = ["Daily", "Monthly"] as const;

export interface QueryGrouping {
  readonly type: "Dimension" | "TagKey";
  readonly name: string;
}

export interface QueryArgs {
  readonly type: (typeof QUERY_TYPES)[number];
  readonly granularity: (typeof QUERY_GRANULARITIES)[number];
  /** `YYYY-MM-DD`, the first UTC day asked for. */
  readonly from: string;
  /** `YYYY-MM-DD`, the last UTC day asked for (inclusive). */
  readonly to: string;
  readonly groupBy: readonly QueryGrouping[];
}

/** The request body for one window. */
export function queryBody(args: QueryArgs): unknown {
  return {
    type: args.type,
    timeframe: "Custom",
    timePeriod: { from: `${args.from}T00:00:00Z`, to: `${args.to}T23:59:59Z` },
    dataset: {
      granularity: args.granularity,
      aggregation: { Cost: { name: "Cost", function: "Sum" } },
      grouping: args.groupBy.map((g) => ({ type: g.type, name: g.name })),
    },
  };
}

function record(v: unknown): Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}

function columnNames(columns: unknown): string[] {
  if (!Array.isArray(columns)) return [];
  return columns.map((c) => {
    const n = record(c)["name"];
    return typeof n === "string" ? n : "";
  });
}

/** The index of the first of `names` the columns hold, else -1. */
function indexOf(columns: readonly string[], ...names: string[]): number {
  for (const n of names) {
    const i = columns.indexOf(n);
    if (i >= 0) return i;
  }
  return -1;
}

type GroupReader = (row: readonly unknown[]) => CostGroup;

function groupReader(columns: readonly string[], g: QueryGrouping): GroupReader {
  const cell = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
  if (g.type === "Dimension") {
    const i = columns.indexOf(g.name);
    return (row) => ({ name: g.name, value: i < 0 ? null : cell(row[i]) });
  }
  const name = `tag:${g.name}`;
  const byKey = columns.indexOf(g.name);
  if (byKey >= 0) return (row) => ({ name, value: cell(row[byKey]) });
  const tag = columns.indexOf("Tag");
  return (row) => {
    const v = tag < 0 ? null : cell(row[tag]);
    const prefix = `${g.name}:`;
    return { name, value: v?.startsWith(prefix) === true ? cell(v.slice(prefix.length)) : null };
  };
}

/** One page of rows. A null reply (a 204) is an empty page. */
export function queryRows(
  reply: unknown,
  groupBy: readonly QueryGrouping[],
): CostListPage<CostRow> {
  if (reply === null) return { items: [], nextCursor: null, skipped: 0 };
  const props = record(record(reply)["properties"]);
  const columns = columnNames(props["columns"]);
  const cost = indexOf(columns, "Cost", "PreTaxCost", "CostUSD");
  if (cost < 0) throw new Error("Azure's query reply has no Cost column");
  const date = indexOf(columns, "UsageDate", "BillingMonth");
  if (date < 0)
    throw new Error("Azure's query reply has no date column (UsageDate or BillingMonth)");
  const currency = indexOf(columns, "Currency");
  const groups = groupBy.map((g) => groupReader(columns, g));
  const rows = Array.isArray(props["rows"]) ? props["rows"] : [];
  const items: CostRow[] = [];
  let skipped = 0;
  for (const raw of rows) {
    if (!Array.isArray(raw)) {
      skipped += 1;
      continue;
    }
    const amount = strictNumber(raw[cost]);
    const day = armDay(raw[date]);
    if (amount === null || day === null) {
      skipped += 1;
      continue;
    }
    items.push({
      date: day,
      amount,
      currency: currency < 0 ? null : currencyOrNull(raw[currency]),
      groups: groups.map((read) => read(raw)),
    });
  }
  return { items, nextCursor: skipTokenOf(props["nextLink"]), skipped };
}
