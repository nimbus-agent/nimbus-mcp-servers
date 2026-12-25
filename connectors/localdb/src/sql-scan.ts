import { readFile } from "node:fs/promises";
import { relative, resolve } from "node:path";
import { requiredEnv } from "../../../shared/env-json-api.ts";
import { assertWithinDir, byExtension, walkFiles } from "../../../shared/walk-files.ts";

/**
 * Local-only reader for saved SQL queries. This module is the MCP-server-side
 * counterpart of the gateway's `mapLocalDbQueryToItem` mapper: it reads `.sql`
 * files from the configured local DB-tool scripts dir (DBeaver/DataGrip/pgAdmin
 * exports) and returns their TEXT + lightweight metadata for semantic recall.
 *
 * No database is ever connected to and no query is ever executed — this is a
 * pure filesystem read, bounded and path-traversal-guarded.
 */

const MAX_FILES = 2000;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_WALK_DEPTH = 12;
const PREVIEW_MAX_CHARS = 4000;

export interface SavedQuery {
  /** Path relative to the configured scripts dir — the stable id. */
  readonly relativePath: string;
  readonly title: string;
  readonly sizeBytes: number;
  readonly lineCount: number;
  /** SQL text, capped. */
  readonly preview: string;
}

function clamp(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

export function baseTitle(relativePath: string): string {
  const segments = relativePath.split(/[/\\]/);
  const last = segments.at(-1) ?? relativePath;
  return last.replace(/\.sql$/i, "");
}

/**
 * Resolve the configured scripts dir from the environment. Throws when unset so
 * the MCP tools surface a clear error rather than reading an empty path.
 */
export function scriptsDir(): string {
  return resolve(requiredEnv("LOCALDB_SCRIPTS_DIR"));
}

/**
 * Path-traversal guard: confirm `candidate` (an absolute resolved path) is the
 * scripts dir itself or a descendant. Rejects `..`-escaping inputs.
 */
export function assertWithinScriptsDir(candidate: string, root: string): void {
  assertWithinDir(candidate, root, "the configured local DB scripts dir");
}

const SQL_EXTENSION = ".sql";

function collectSqlFiles(root: string): Promise<string[]> {
  return walkFiles(root, {
    maxFiles: MAX_FILES,
    maxDepth: MAX_WALK_DEPTH,
    rootSetBy: "LOCALDB_SCRIPTS_DIR",
    select: byExtension(SQL_EXTENSION),
  });
}

/** Why the scan left a `.sql` file out. A blank file is no query and is not reported. */
const NOT_TEXT = "it is not a text file";
const OVER_READ_LIMIT = "it is over 2 MiB, and a saved query larger than that is not read";

/** A `.sql` file the scan left out, and why. */
export interface SkippedSqlFile {
  readonly relativePath: string;
  readonly reason: string;
}

/**
 * A saved query's text, or null when the bytes are not text. SQL Server Management Studio saves
 * UTF-16 with a byte order mark, so that is read as what it is; any other NUL byte means a binary
 * file that merely ends in `.sql`.
 */
function decodeSql(buf: Buffer): string | null {
  if (buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString("utf16le");
  return buf.includes(0) ? null : buf.toString("utf8");
}

/** What one `.sql` file is: a query, a file left out for `reason`, or null when blank or missing. */
type SqlFile = { readonly query: SavedQuery } | { readonly reason: string } | null;

async function readSqlFile(path: string, root: string): Promise<SqlFile> {
  let buf: Buffer;
  try {
    buf = await readFile(path);
  } catch {
    return null;
  }
  if (buf.byteLength > MAX_FILE_BYTES) return { reason: OVER_READ_LIMIT };
  const sql = decodeSql(buf);
  if (sql === null) return { reason: NOT_TEXT };
  if (sql.trim() === "") return null;
  const relativePath = relative(root, path);
  return {
    query: {
      relativePath,
      title: baseTitle(relativePath) || relativePath,
      sizeBytes: buf.byteLength,
      lineCount: sql.split("\n").length,
      preview: clamp(sql, PREVIEW_MAX_CHARS),
    },
  };
}

/** Read all saved `.sql` queries under the configured scripts dir (bounded). */
export async function scanSavedQueries(): Promise<SavedQuery[]> {
  return (await scanSavedQueriesWithSkips()).queries;
}

/** As `scanSavedQueries`, plus the files left out and why, so a listing can say so. */
export async function scanSavedQueriesWithSkips(): Promise<{
  readonly queries: SavedQuery[];
  readonly skipped: SkippedSqlFile[];
}> {
  const root = scriptsDir();
  const files = await collectSqlFiles(root);
  const out: SavedQuery[] = [];
  const skipped: SkippedSqlFile[] = [];
  for (const file of files) {
    assertWithinScriptsDir(file, root);
    const read = await readSqlFile(file, root); // NOSONAR S9382: one file at a time on purpose — up to MAX_FILES (2000) files, each read whole before the 2 MiB cap is checked, so a fan-out would open thousands of descriptors and buffer every file at once.
    if (read === null) continue;
    if ("query" in read) out.push(read.query);
    else skipped.push({ relativePath: relative(root, file), reason: read.reason });
  }
  return { queries: out, skipped };
}

/**
 * Read one saved query by its relative path (path-guarded). Only a `.sql` file is a saved query:
 * the list shows no other kind, so the get reads no other kind either. `null` when no query is at
 * the path; a file that is there but not readable as a query throws, saying why.
 */
export async function getSavedQuery(relativePath: string): Promise<SavedQuery | null> {
  const root = scriptsDir();
  const candidate = resolve(root, relativePath);
  assertWithinScriptsDir(candidate, root);
  if (!candidate.toLowerCase().endsWith(SQL_EXTENSION)) {
    throw new Error(`Not a saved query (.sql): ${relativePath}`);
  }
  const read = await readSqlFile(candidate, root);
  if (read === null) return null;
  if ("query" in read) return read.query;
  throw new Error(`${relative(root, candidate)} could not be read: ${read.reason}`);
}

/** Substring search over saved-query title / relative path / SQL text. */
export function filterSavedQueries(queries: readonly SavedQuery[], query: string): SavedQuery[] {
  const q = query.trim().toLowerCase();
  if (q === "") {
    return [...queries];
  }
  return queries.filter(
    (sq) =>
      sq.title.toLowerCase().includes(q) ||
      sq.relativePath.toLowerCase().includes(q) ||
      sq.preview.toLowerCase().includes(q),
  );
}
