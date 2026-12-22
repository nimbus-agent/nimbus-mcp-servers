/** One object's metadata. */

import { sfLiteral, splitObjectName, storedName } from "./object-names.ts";
import { executeStatement, rowsFromStatementsResponse } from "./sql-api.ts";

export function tableKey(row: Record<string, unknown>): string {
  const db = typeof row["database_name"] === "string" ? row["database_name"].toLowerCase() : "";
  const schema = typeof row["schema_name"] === "string" ? row["schema_name"].toLowerCase() : "";
  const table = typeof row["table_name"] === "string" ? row["table_name"].toLowerCase() : "";
  return `${db}.${schema}.${table}`;
}

/**
 * The metadata a comment or tag change is previewed against: the object's COMMENT and its tags,
 * direct and inherited. Two statements, both live (never ACCOUNT_USAGE, whose TAG_REFERENCES lags
 * up to 120 minutes):
 * - `SHOW TABLES|VIEWS LIKE '<name>' IN SCHEMA db.schema` for the `comment` column. The LIKE pattern
 *   supports the wildcards % and _ and the page documents no escape for them
 *   (https://docs.snowflake.com/en/sql-reference/sql/show-tables), so none is relied on: the pattern
 *   only NARROWS the rows, and the object is picked by exact name in code.
 * - `INFORMATION_SCHEMA.TAG_REFERENCES('db.schema.name', 'TABLE')`; the domain TABLE covers views
 *   (https://docs.snowflake.com/en/sql-reference/functions/tag_references).
 * Metadata only: no row data is ever selected.
 */
export async function objectMetadata(
  objectType: "table" | "view",
  object: string,
): Promise<Record<string, unknown>> {
  const { db, schema, name } = splitObjectName(object);
  const verb = objectType === "view" ? "VIEWS" : "TABLES";
  const shown = rowsFromStatementsResponse(
    await executeStatement(
      `SHOW ${verb} LIKE ${sfLiteral(name.startsWith('"') ? name.slice(1, -1) : name)} IN SCHEMA ${db}.${schema}`,
    ),
  );
  const wanted = storedName(name);
  const row = shown.find((r) => r["name"] === wanted);
  if (row === undefined) throw new Error(`Snowflake ${objectType} not found: ${object}`);
  const tagRows = rowsFromStatementsResponse(
    await executeStatement(
      `SELECT tag_database, tag_schema, tag_name, tag_value FROM TABLE(${db}.INFORMATION_SCHEMA.TAG_REFERENCES(${sfLiteral(object)}, 'TABLE'))`,
    ),
  );
  // A tag is a schema object: two tags named PII in different schemas are different tags, so each
  // entry carries where its tag lives, and the order is by fully qualified name, then value.
  const qualified = (t: { database: string; schema: string; name: string }): string =>
    `${t.database}.${t.schema}.${t.name}`;
  const tags = tagRows
    .map((t) => ({
      database: scalarText(t["tag_database"] ?? ""),
      schema: scalarText(t["tag_schema"] ?? ""),
      name: scalarText(t["tag_name"] ?? ""),
      value: t["tag_value"] ?? null,
    }))
    .sort(
      (a, b) =>
        qualified(a).localeCompare(qualified(b)) ||
        scalarText(a.value).localeCompare(scalarText(b.value)),
    );
  return { object, objectType, comment: row["comment"] ?? "", tags };
}

/** A cell of a statement reply as text: a scalar as `String` writes it, anything else as its JSON. */
function scalarText(v: unknown): string {
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean" || typeof v === "bigint") return String(v);
  if (v === null || v === undefined) return String(v);
  return JSON.stringify(v) ?? "";
}
