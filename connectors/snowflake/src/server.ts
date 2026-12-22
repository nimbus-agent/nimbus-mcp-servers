import { z } from "zod";
import { type ConsentServer, createWriteToolRegistrar } from "../../../shared/consent-kit.ts";
import { cursorListInputSchema } from "../../../shared/cursor-list-tool.ts";
import { searchToolInputSchema } from "../../../shared/mcp-search-tool.ts";
import { mcpJsonResult as jsonResult } from "../../../shared/mcp-tool-kit.ts";
import {
  runReadOnlyMcpConnector,
  type ZodToolRegistrar,
} from "../../../shared/run-read-only-mcp-connector.ts";
import { objectMetadata, tableKey } from "./object-metadata.ts";
import { assertSfIdentifier, scopeObjectName, sfLiteral } from "./object-names.ts";
import { filterSnowflakeTables } from "./search-filter.ts";
import { executeStatement } from "./sql-api.ts";
import { fetchTables, withColumns } from "./table-columns.ts";

export { scopeObjectName } from "./object-names.ts";
export type { SnowflakeColumn } from "./table-columns.ts";

/**
 * Register the three read-only Snowflake tools on `reg`. Exported (rather than inlined into the
 * `runReadOnlyMcpConnector` call) so the tool handlers can be exercised in unit tests without
 * starting a real stdio transport.
 */
export function registerSnowflakeTools(reg: ZodToolRegistrar, server: unknown): void {
  // Despite the read-only helper's name, this connector exposes write tools. The consent
  // kit needs the real server, which the helper now passes through as its second argument.
  const registerWriteTool = createWriteToolRegistrar(server as ConsentServer, {
    connector: "snowflake",
    scopeEnv: "NIMBUS_MCP_SNOWFLAKE_WRITE_SCOPE",
    scopeKinds: ["object"],
  });

  reg(
    "snowflake_list",
    "List Snowflake tables across all databases and schemas, each with its `columns` (`{ name, type, nullable, ordinal }`, metadata only, never row data or defaults; `columns_complete` is false when they may be cut). Paginated: `cursor` (opaque offset) + `limit` (default 200, max 500) → `{ items, nextCursor }`.",
    cursorListInputSchema(),
    async (p) => {
      const limit = p.limit ?? 200;
      const offset =
        p.cursor === null || p.cursor === undefined || p.cursor === ""
          ? 0
          : Math.max(0, Number.parseInt(p.cursor, 10) || 0);
      const tables = await fetchTables({ limit, offset });
      const items = await withColumns(tables);
      const nextCursor = tables.length === limit ? String(offset + limit) : null;
      return jsonResult({ items, nextCursor });
    },
  );

  reg(
    "snowflake_get",
    "Fetch one Snowflake table by its fully-qualified id (`database.schema.table`, case-insensitive). Throws when the table is not found.",
    z.object({
      id: z.string().min(1),
    }),
    async (p) => {
      const tables = await fetchTables();
      const needle = p.id.toLowerCase();
      const found = tables.find((row) => tableKey(row) === needle);
      if (found === undefined) {
        throw new Error(`Snowflake table not found: ${p.id}`);
      }
      const [withCols] = await withColumns([found], found["table_name"] as string);
      return jsonResult(withCols);
    },
  );

  reg(
    "snowflake_search",
    "Substring search across Snowflake tables. Matches the query (case-insensitive) against table name, schema name, and database name. Returns a `{ matches: [...] }` envelope.",
    searchToolInputSchema(200),
    async (p) => {
      const tables = await fetchTables();
      const matches = filterSnowflakeTables(tables, { query: p.query, limit: p.limit });
      return jsonResult({ matches });
    },
  );

  reg(
    "snowflake_object_metadata_get",
    "Get a table's or view's COMMENT and tags (direct and inherited) by fully qualified name: {object, objectType, comment, tags:[{name, value}]}. The before-state of snowflake_comment_set and snowflake_tag_set; objectType defaults to table. Metadata only, never row data.",
    z.object({
      objectType: z.enum(["table", "view"]).optional(),
      object: z.string().min(1),
    }),
    async (p) => jsonResult(await objectMetadata(p.objectType ?? "table", p.object)),
  );

  registerWriteTool(
    "snowflake_tag_set",
    {
      mutates: "snowflake.tag.set",
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "object", value: scopeObjectName(p.object) }),
    },
    "Set or unset a governance TAG on a table. `ALTER TABLE <object> SET TAG <tag> = '<value>'`; omit `value` to UNSET.",
    z.object({
      object: z.string().min(1),
      tag: z.string().min(1),
      value: z.string().optional(),
    }),
    async (p) => {
      const obj = assertSfIdentifier(p.object, "object");
      const tag = assertSfIdentifier(p.tag, "tag");
      const statement =
        p.value === undefined
          ? `ALTER TABLE ${obj} UNSET TAG ${tag}`
          : `ALTER TABLE ${obj} SET TAG ${tag} = ${sfLiteral(p.value)}`;
      await executeStatement(statement);
      return jsonResult({ status: "ok", object: obj, tag });
    },
  );

  registerWriteTool(
    "snowflake_comment_set",
    {
      mutates: "snowflake.comment.set",
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "object", value: scopeObjectName(p.object) }),
    },
    "Set a COMMENT on a table. `COMMENT ON TABLE <object> IS '<comment>'`.",
    z.object({ object: z.string().min(1), comment: z.string() }),
    async (p) => {
      const obj = assertSfIdentifier(p.object, "object");
      await executeStatement(`COMMENT ON TABLE ${obj} IS ${sfLiteral(p.comment)}`);
      return jsonResult({ status: "ok", object: obj });
    },
  );
}

// Exported so the bundled-connector registry can start this server explicitly: `import.meta.main`
// is false under an import, and the module must stay importable by tests without connecting stdio.
export async function startConnector(): Promise<void> {
  await runReadOnlyMcpConnector("nimbus-snowflake", registerSnowflakeTools);
}

if (import.meta.main) await startConnector();
