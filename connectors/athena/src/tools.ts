import { z } from "zod";
import {
  asArray,
  awsCliArg,
  createCliJsonRunner,
  isRecord,
  stringField,
} from "../../../shared/cli-json-kit.ts";
import { mcpJsonResult as jsonResult } from "../../../shared/mcp-tool-kit.ts";
import { nimbusSpawn } from "../../../shared/nimbus-spawn.ts";
import type { ZodToolRegistrar } from "../../../shared/run-read-only-mcp-connector.ts";

/**
 * A catalog / database / table name passed as a value to the `aws athena` CLI.
 * Rejected at the schema boundary (`awsCliArg`) if it begins with `-` (argv flag
 * smuggling), contains control characters, or starts with a prefix that makes the
 * CLI read the value from a file or a URL instead — `file://<path>` as a table name
 * would send that file to AWS, and an error can quote it back.
 */

/**
 * Amazon Athena (Tier-3, metadata-only) MCP tool surface. ALL tools index
 * catalog / database / TABLE-metadata only (data catalogs, databases, table
 * names, table types, column names + types, partition keys, parameters,
 * timestamps). NONE fetch row / cell / query-result data — there is NO
 * `start-query-execution`, NO `get-query-results`, NO `get-query-execution`.
 * The names are introspected by the `assertNoRowDataTools` contract test, so
 * they must never contain a row-data segment (query/rows/results/scan/…).
 */
export const ATHENA_TOOL_NAMES = ["athena_list", "athena_get", "athena_search"] as const;

const PAGE = "200";

/**
 * Run `aws athena <args> --output json` and parse stdout. The AWS CLI reads
 * AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY / AWS_DEFAULT_REGION / AWS_PROFILE
 * natively from the process env injected at spawn time. Throws on non-zero exit.
 */
const athenaCli = createCliJsonRunner(
  {
    argv: (args) => ["aws", "athena", ...args, "--output", "json"],
    label: "aws athena",
    emptyResult: {},
  },
  nimbusSpawn,
);

function catalogMatches(entry: unknown, q: string): boolean {
  if (!isRecord(entry)) {
    return false;
  }
  return stringField(entry, "CatalogName").toLowerCase().includes(q.toLowerCase());
}

function nameMatches(entry: unknown, q: string): boolean {
  if (!isRecord(entry)) {
    return false;
  }
  return stringField(entry, "Name").toLowerCase().includes(q.toLowerCase());
}

// Databases and tables are both matched on their `Name` field.
const databaseMatches = nameMatches;
const tableMatches = nameMatches;

/**
 * Register the read-only, metadata-only Athena tools onto the given registrar.
 * Shared between `server.ts` (live) and the contract test (introspection).
 */
export function registerAthenaTools(reg: ZodToolRegistrar): void {
  reg(
    "athena_list",
    "List Athena data catalogs, the databases in a catalog, or the tables in a database — METADATA ONLY. With no arguments, lists data catalogs (`aws athena list-data-catalogs`). With `catalog` set, lists that catalog's databases (`aws athena list-databases`). With `catalog` + `database` set, lists that database's table metadata (`aws athena list-table-metadata`) — each entry carries `Name`, `TableType`, `Columns`, and `PartitionKeys`. Never runs a query or returns row/cell data.",
    z.object({
      catalog: awsCliArg.optional(),
      database: awsCliArg.optional(),
    }),
    async (p) => {
      if (p.catalog === undefined) {
        return jsonResult(await athenaCli(["list-data-catalogs", "--max-results", PAGE]));
      }
      if (p.database === undefined) {
        return jsonResult(
          await athenaCli(["list-databases", "--catalog-name", p.catalog, "--max-results", PAGE]),
        );
      }
      return jsonResult(
        await athenaCli([
          "list-table-metadata",
          "--catalog-name",
          p.catalog,
          "--database-name",
          p.database,
          "--max-results",
          PAGE,
        ]),
      );
    },
  );

  reg(
    "athena_get",
    "Fetch one Athena table's schema + METADATA (`aws athena get-table-metadata`). Returns the table object including `Columns` (column names + types only), `PartitionKeys`, `TableType`, `Parameters`, and timestamps. No cell values or query results are returned — schema/metadata only.",
    z.object({
      catalog: awsCliArg,
      database: awsCliArg,
      table: awsCliArg,
    }),
    async (p) => {
      return jsonResult(
        await athenaCli([
          "get-table-metadata",
          "--catalog-name",
          p.catalog,
          "--database-name",
          p.database,
          "--table-name",
          p.table,
        ]),
      );
    },
  );

  reg(
    "athena_search",
    "Substring search over Athena catalog, database, and table NAMES (case-insensitive) — METADATA ONLY. With no `catalog`, searches data-catalog names. With `catalog` set (no `database`), searches that catalog's database names. With `catalog` + `database` set, searches that database's table names. Returns a `{ matches: [...] }` envelope of metadata entries. Never runs a query or samples row data.",
    z.object({
      catalog: awsCliArg.optional(),
      database: awsCliArg.optional(),
      query: z.string().min(1),
    }),
    async (p) => {
      if (p.catalog === undefined) {
        const root = await athenaCli(["list-data-catalogs", "--max-results", PAGE]);
        const matches = asArray(root, "DataCatalogsSummary").filter((c) =>
          catalogMatches(c, p.query),
        );
        return jsonResult({ matches });
      }
      if (p.database === undefined) {
        const root = await athenaCli([
          "list-databases",
          "--catalog-name",
          p.catalog,
          "--max-results",
          PAGE,
        ]);
        const matches = asArray(root, "DatabaseList").filter((d) => databaseMatches(d, p.query));
        return jsonResult({ matches });
      }
      const root = await athenaCli([
        "list-table-metadata",
        "--catalog-name",
        p.catalog,
        "--database-name",
        p.database,
        "--max-results",
        PAGE,
      ]);
      const matches = asArray(root, "TableMetadataList").filter((t) => tableMatches(t, p.query));
      return jsonResult({ matches });
    },
  );
}
