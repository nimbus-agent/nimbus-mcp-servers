/**
 * Spend from the Cloud Billing export to BigQuery, as the cost kit's rows: the SQL, the table's
 * partition scheme, the reply mapping and the paging cursor. The HTTP calls are `cost-tools.ts`'s.
 *
 * Export columns (https://docs.cloud.google.com/billing/docs/how-to/export-data-bigquery-tables/standard-usage):
 * `cost` is FLOAT64 in `currency`; `credits[].amount` is negative; net spend is cost plus credits.
 * Sums are taken as NUMERIC so a month of float rows does not drift. The only caller text in the
 * SQL is the table name, which `gcp-paths.ts` has already limited to three plain identifiers: an
 * identifier cannot be a query parameter. A label key is a parameter.
 */
import { z } from "zod";
import {
  type CostListPage,
  type CostRow,
  currencyOrNull,
  strictNumber,
} from "../../../shared/cost-kit.ts";
import { bqJobId, bqLocation, labelKey, projectId } from "./gcp-paths.ts";

export type ExportGroup =
  | "service"
  | "sku"
  | "project"
  | "region"
  | "cost_type"
  | `label:${string}`;

export const EXPORT_GROUPS = ["service", "sku", "project", "region", "cost_type"] as const;

/** One group, as a tool argument: a column name, or `label:<key>`. */
export const exportGroup = z.union([
  z.enum(EXPORT_GROUPS),
  z
    .string()
    .regex(/^label:/, "a group is service, sku, project, region, cost_type or label:<key>")
    .refine((s) => labelKey.safeParse(s.slice("label:".length)).success, "not a label key"),
]) as z.ZodType<ExportGroup>;

export const exportGroups = z
  .array(exportGroup)
  .max(2, "group by at most 2 dimensions")
  .refine((g) => new Set(g).size === g.length, "a group may not be named twice");

export type Partition =
  | { readonly kind: "ingestion" }
  | { readonly kind: "column"; readonly name: string; readonly type: "TIMESTAMP" | "DATE" }
  | { readonly kind: "none" };

export interface QueryParameter {
  readonly name: string;
  readonly parameterType: { readonly type: "STRING" };
  readonly parameterValue: { readonly value: string };
}

const COLUMN: Readonly<Record<(typeof EXPORT_GROUPS)[number], string>> = {
  service: "service.description",
  sku: "sku.description",
  project: "project.id",
  region: "location.region",
  cost_type: "cost_type",
};

function record(v: unknown): Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}

/** The table's partition scheme from `tables.get`, as the gateway's `gcp-billing-query.ts` reads it. */
export function partitionOf(meta: unknown): Partition {
  const tp = record(record(meta)["timePartitioning"]);
  if (Object.keys(tp).length === 0) return { kind: "none" };
  const field = tp["field"];
  if (field === undefined) return { kind: "ingestion" };
  if (typeof field !== "string" || !/^[A-Za-z_][A-Za-z0-9_]{0,299}$/.test(field))
    return { kind: "none" };
  const fields = record(record(meta)["schema"])["fields"];
  const col = Array.isArray(fields)
    ? fields.map(record).find((f) => f["name"] === field)
    : undefined;
  const type = col?.["type"];
  return type === "TIMESTAMP" || type === "DATE"
    ? { kind: "column", name: field, type }
    : { kind: "none" };
}

function partitionClause(p: Partition): string {
  switch (p.kind) {
    case "ingestion":
      return "_PARTITIONTIME >= TIMESTAMP_SUB(TIMESTAMP(@start), INTERVAL 1 DAY) AND ";
    case "column":
      return p.type === "DATE"
        ? `\`${p.name}\` >= DATE_SUB(CAST(@start AS DATE), INTERVAL 1 DAY) AND `
        : `\`${p.name}\` >= TIMESTAMP_SUB(TIMESTAMP(@start), INTERVAL 1 DAY) AND `;
    case "none":
      return "";
  }
}

const NET =
  "SUM(CAST(cost AS NUMERIC) + IFNULL((SELECT SUM(CAST(c.amount AS NUMERIC)) FROM UNNEST(IFNULL(credits, [])) c), NUMERIC '0'))";
const GROSS = "SUM(CAST(cost AS NUMERIC))";

/**
 * The spend query. `@start` and `@end` (`YYYY-MM-DD`, the end exclusive) are the caller's to add;
 * the returned `params` are the label keys, `@label<i>` for the group at index i.
 */
export function exportSql(
  table: string,
  partition: Partition,
  groupBy: readonly ExportGroup[],
  granularity: "Daily" | "Monthly",
  basis: "net" | "gross",
): { sql: string; params: QueryParameter[] } {
  const params: QueryParameter[] = [];
  const groups = groupBy.map((g, i) => {
    if (g.startsWith("label:")) {
      params.push({
        name: `label${String(i)}`,
        parameterType: { type: "STRING" },
        parameterValue: { value: g.slice("label:".length) },
      });
      return `(SELECT l.value FROM UNNEST(IFNULL(labels, [])) l WHERE l.key = @label${String(i)} LIMIT 1) AS g${String(i)}`;
    }
    return `${COLUMN[g as (typeof EXPORT_GROUPS)[number]]} AS g${String(i)}`;
  });
  const day =
    granularity === "Monthly"
      ? "DATE_TRUNC(DATE(usage_start_time), MONTH)"
      : "DATE(usage_start_time)";
  const select = [`${day} AS usage_day`, "currency AS currency_code", ...groups].join(", ");
  const groupCols = ["usage_day", "currency_code", ...groupBy.map((_, i) => `g${String(i)}`)].join(
    ", ",
  );
  const sql = [
    `SELECT ${select}, ${basis === "net" ? NET : GROSS} AS amount_sum`,
    `FROM \`${table}\``,
    `WHERE ${partitionClause(partition)}usage_start_time >= TIMESTAMP(@start) AND usage_start_time < TIMESTAMP(@end)`,
    `GROUP BY ${groupCols}`,
    `ORDER BY ${groupCols}`,
  ].join("\n");
  return { sql, params };
}

/** A group's name in a row: the column's, or `tag:<key>` for a label, as the kit names tags. */
const groupName = (g: ExportGroup): string =>
  g.startsWith("label:") ? `tag:${g.slice("label:".length)}` : g;

/** A query reply (`jobs.query` or `getQueryResults`) as one page of rows; paging is the caller's. */
export function exportRows(reply: unknown, groupBy: readonly ExportGroup[]): CostListPage<CostRow> {
  const r = record(reply);
  const fields = record(r["schema"])["fields"];
  const names = Array.isArray(fields) ? fields.map((f) => record(f)["name"]) : [];
  const at = (name: string): number => {
    const i = names.indexOf(name);
    if (i < 0) throw new Error(`the query reply has no ${name} column`);
    return i;
  };
  const iDay = at("usage_day");
  const iCurrency = at("currency_code");
  const iAmount = at("amount_sum");
  const iGroups = groupBy.map((_, i) => at(`g${String(i)}`));
  const items: CostRow[] = [];
  let skipped = 0;
  const rows = Array.isArray(r["rows"]) ? r["rows"] : [];
  for (const row of rows) {
    const cells = record(row)["f"];
    const cell = (i: number): unknown => (Array.isArray(cells) ? record(cells[i])["v"] : undefined);
    const day = cell(iDay);
    const amount = strictNumber(cell(iAmount));
    if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day) || amount === null) {
      skipped += 1;
      continue;
    }
    items.push({
      date: day,
      amount,
      currency: currencyOrNull(cell(iCurrency)),
      groups: groupBy.map((g, k) => {
        const v = cell(iGroups[k] ?? -1);
        return { name: groupName(g), value: typeof v === "string" ? v : null };
      }),
    });
  }
  return { items, nextCursor: null, skipped };
}

export interface ExportCursor {
  readonly project: string;
  readonly jobId: string;
  readonly location: string | null;
  readonly pageToken: string | null;
  readonly groupBy: readonly ExportGroup[];
}

const cursorSchema = z.object({
  project: projectId,
  jobId: bqJobId,
  location: bqLocation.nullable(),
  pageToken: z.string().min(1).max(2048).nullable(),
  groupBy: exportGroups,
});

export function encodeCursor(c: ExportCursor): string {
  return Buffer.from(JSON.stringify(c)).toString("base64url");
}

/** A cursor this tool made, every field checked again: it came back through the model. */
export function decodeCursor(s: string): ExportCursor {
  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.from(s, "base64url").toString("utf8"));
  } catch {
    throw new Error("the cursor is not one this tool returned");
  }
  const parsed = cursorSchema.safeParse(raw);
  if (!parsed.success) throw new Error("the cursor is not one this tool returned");
  return parsed.data;
}
