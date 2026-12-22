/** Listing tables and reading their columns, within the reply bounds. */

import { asRecord } from "../../../shared/search-filter.ts";
import { executeStatement, rowsFromStatementsResponse } from "./sql-api.ts";

const TABLES_SQL =
  "SELECT table_catalog AS database_name, table_schema AS schema_name, table_name, " +
  "row_count, last_altered FROM information_schema.tables WHERE table_schema <> 'INFORMATION_SCHEMA'";

/**
 * Fetch table metadata. With no `page`, returns the full set (used by `snowflake_get` /
 * `snowflake_search`, which must scan every table). With a `page`, appends a deterministic
 * `ORDER BY … LIMIT … OFFSET …` so `snowflake_list` can drain pages — only numbers are
 * interpolated, so there is no SQL-injection surface.
 */
export async function fetchTables(page?: {
  limit: number;
  offset: number;
}): Promise<Record<string, unknown>[]> {
  const statement =
    page === undefined
      ? TABLES_SQL
      : // (table_catalog, table_schema, table_name) uniquely identifies a table in INFORMATION_SCHEMA
        // — a TOTAL order, so OFFSET paging cannot skip or duplicate rows across pages.
        `${TABLES_SQL} ORDER BY table_catalog, table_schema, table_name LIMIT ${page.limit} OFFSET ${page.offset}`;
  return rowsFromStatementsResponse(await executeStatement(statement));
}

/** Column names, types and nullability only. NEVER `column_default`, `comment` or any row data. */
const COLUMNS_SQL =
  "SELECT table_catalog AS database_name, table_schema AS schema_name, table_name, " +
  "column_name, data_type, is_nullable, ordinal_position FROM information_schema.columns";

/** At most this many schemas get a column query per page; tables in the rest are marked incomplete. */
const MAX_SCHEMAS_PER_PAGE = 50;
/** At most this many column rows per schema query; a cut schema marks its tables incomplete. */
const MAX_COLUMNS_PER_SCHEMA = 20_000;

/** A string literal for a value read back from Snowflake: doubles `'` and `\` (Snowflake's escape). */
function sfValueLiteral(v: string): string {
  return `'${v.replaceAll("\\", "\\\\").replaceAll("'", "''")}'`;
}

/** Collision-free (database, schema) key. */
function schemaKey(db: string, schema: string): string {
  return JSON.stringify([db, schema]);
}

export interface SnowflakeColumn {
  name: string;
  type: string | null;
  nullable: boolean | null;
  ordinal: number | null;
}

/** Snowflake lists every result partition in `partitionInfo`; the response body holds only the first. */
function hasMorePartitions(parsed: unknown): boolean {
  const info = asRecord(asRecord(parsed)?.["resultSetMetaData"])?.["partitionInfo"];
  return Array.isArray(info) && info.length > 1;
}

/** Case-preserving key: `USERS` and `"users"` are different tables, so the lowercased key will not do. */
function exactTableKey(row: Record<string, unknown>): string {
  return JSON.stringify([row["database_name"], row["schema_name"], row["table_name"]]);
}

/**
 * Column metadata for the given tables: ONE `information_schema.columns` query per distinct
 * (database, schema), not per table, each capped at {@link MAX_COLUMNS_PER_SCHEMA} rows, and at most
 * {@link MAX_SCHEMAS_PER_PAGE} schemas. Returns the columns by table key plus the keys of tables whose
 * columns may be incomplete (schema over the cap, cut result, or a failed query).
 */
async function fetchColumnsFor(
  tables: Record<string, unknown>[],
  onlyTable?: string,
): Promise<{ byTable: Map<string, SnowflakeColumn[]>; incomplete: Set<string> }> {
  const byTable = new Map<string, SnowflakeColumn[]>();
  const incomplete = new Set<string>();
  const schemas = distinctSchemas(tables, incomplete);
  let queried = 0;
  const failed = new Set<string>();
  for (const [key, { db, schema }] of schemas) {
    if (queried >= MAX_SCHEMAS_PER_PAGE) {
      failed.add(key);
      continue;
    }
    queried++;
    try {
      // One statement at a time on purpose: up to 50 schemas, and the warehouse is the owner's.
      const complete = await readSchemaColumns(db, schema, onlyTable, byTable); // NOSONAR S9382: sequential on purpose, see above.
      if (!complete) failed.add(key);
    } catch {
      failed.add(key);
    }
  }
  for (const t of tables) {
    const db = t["database_name"];
    const schema = t["schema_name"];
    if (typeof db === "string" && typeof schema === "string" && failed.has(schemaKey(db, schema))) {
      incomplete.add(exactTableKey(t));
    }
  }
  return { byTable, incomplete };
}

/** The distinct (database, schema) pairs of `tables`; a table without both names goes to `incomplete`. */
function distinctSchemas(
  tables: Record<string, unknown>[],
  incomplete: Set<string>,
): Map<string, { db: string; schema: string }> {
  const schemas = new Map<string, { db: string; schema: string }>();
  for (const t of tables) {
    const db = t["database_name"];
    const schema = t["schema_name"];
    if (typeof db !== "string" || typeof schema !== "string") {
      incomplete.add(exactTableKey(t));
      continue;
    }
    schemas.set(schemaKey(db, schema), { db, schema });
  }
  return schemas;
}

/**
 * Query one schema's columns into `byTable`. Returns false when the result may be cut (over the cap,
 * or more partitions than this response holds); a failed query throws.
 */
async function readSchemaColumns(
  db: string,
  schema: string,
  onlyTable: string | undefined,
  byTable: Map<string, SnowflakeColumn[]>,
): Promise<boolean> {
  const filter =
    `WHERE table_catalog = ${sfValueLiteral(db)} AND table_schema = ${sfValueLiteral(schema)}` +
    (onlyTable === undefined ? "" : ` AND table_name = ${sfValueLiteral(onlyTable)}`);
  const parsed = await executeStatement(
    `${COLUMNS_SQL} ${filter} ORDER BY table_name, ordinal_position LIMIT ${MAX_COLUMNS_PER_SCHEMA + 1}`,
  );
  const rows = rowsFromStatementsResponse(parsed);
  for (const r of rows.slice(0, MAX_COLUMNS_PER_SCHEMA)) {
    const col = columnOf(r);
    if (col === undefined) continue;
    const k = exactTableKey(r);
    const list = byTable.get(k);
    if (list === undefined) byTable.set(k, [col]);
    else list.push(col);
  }
  // Only the first result partition comes back in this response; a LIMIT does not prove it holds every row.
  return !(rows.length > MAX_COLUMNS_PER_SCHEMA || hasMorePartitions(parsed));
}

/** `YES` is true, `NO` is false, anything else is unknown. */
function nullableOf(value: unknown): boolean | null {
  if (value === "YES") return true;
  if (value === "NO") return false;
  return null;
}

/** One `information_schema.columns` row as a column, or undefined when it has no name. */
function columnOf(r: Record<string, unknown>): SnowflakeColumn | undefined {
  const name = r["column_name"];
  if (typeof name !== "string" || name === "") return undefined;
  const ordinal = Number(r["ordinal_position"]);
  return {
    name,
    type: typeof r["data_type"] === "string" ? r["data_type"] : null,
    nullable: nullableOf(r["is_nullable"]),
    ordinal: Number.isFinite(ordinal) ? ordinal : null,
  };
}

/** Adds `columns` (`{ name, type, nullable, ordinal }[]`) and `columns_complete` to each table row. */
export async function withColumns(
  tables: Record<string, unknown>[],
  onlyTable?: string,
): Promise<Record<string, unknown>[]> {
  const { byTable, incomplete } = await fetchColumnsFor(tables, onlyTable);
  return tables.map((t) => {
    const k = exactTableKey(t);
    return { ...t, columns: byTable.get(k) ?? [], columns_complete: !incomplete.has(k) };
  });
}
