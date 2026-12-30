import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  byToolName,
  type CapturedTools,
  captureTools,
} from "../../../scripts/connector-tool-harness.ts";
import { getSavedQuery, scanSavedQueries } from "../src/sql-scan.ts";
import { LOCALDB_TOOL_NAMES, registerLocaldbTools } from "../src/tools.ts";

const ACTIVE_USERS = "-- active users\nSELECT id, email\nFROM users\nWHERE active;\n";
const REVENUE = "SELECT sum(amount) FROM invoices;";

type Envelope = Record<string, unknown>;

let dir: string;
let tools: CapturedTools;
const prev = process.env["LOCALDB_SCRIPTS_DIR"];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "nimbus-localdb-tools-"));
  process.env["LOCALDB_SCRIPTS_DIR"] = dir;
  await writeFile(join(dir, "active_users.sql"), ACTIVE_USERS, "utf8");
  await mkdir(join(dir, "finance"));
  await writeFile(join(dir, "finance", "Revenue.SQL"), REVENUE, "utf8");
  tools = captureTools(registerLocaldbTools);
});

afterEach(async () => {
  if (prev === undefined) {
    delete process.env["LOCALDB_SCRIPTS_DIR"];
  } else {
    process.env["LOCALDB_SCRIPTS_DIR"] = prev;
  }
  await rm(dir, { recursive: true, force: true });
});

function byPath(rows: Envelope[]): Envelope[] {
  return [...rows].sort((a, b) =>
    String(a["relativePath"]).localeCompare(String(b["relativePath"])),
  );
}

const ACTIVE_USERS_ENVELOPE = {
  relativePath: "active_users.sql",
  title: "active_users",
  sizeBytes: Buffer.byteLength(ACTIVE_USERS),
  lineCount: 5,
  sql: ACTIVE_USERS,
};

describe("localdb tools", () => {
  it("registers exactly LOCALDB_TOOL_NAMES", () => {
    expect(tools.names()).toEqual([...LOCALDB_TOOL_NAMES].sort(byToolName));
  });

  it("list returns every saved query's text and metadata", async () => {
    const out = (await tools.callJson("localdb_list")) as { items: Envelope[] };
    expect(byPath(out.items)).toEqual([
      ACTIVE_USERS_ENVELOPE,
      {
        relativePath: join("finance", "Revenue.SQL"),
        title: "Revenue",
        sizeBytes: Buffer.byteLength(REVENUE),
        lineCount: 1,
        sql: REVENUE,
      },
    ]);
  });

  it("list returns 100 queries by default and honours an explicit limit", async () => {
    await mkdir(join(dir, "bulk"));
    await Promise.all(
      Array.from({ length: 99 }, (_, i) =>
        writeFile(join(dir, "bulk", `q${String(i)}.sql`), "SELECT 1;", "utf8"),
      ),
    );
    // 2 + 99 = 101 saved queries.
    expect(((await tools.callJson("localdb_list")) as { items: Envelope[] }).items).toHaveLength(
      100,
    );
    expect(
      ((await tools.callJson("localdb_list", { limit: 4 })) as { items: Envelope[] }).items,
    ).toHaveLength(4);
  });

  it("get returns one query by relative path, or item: null", async () => {
    expect(await tools.callJson("localdb_get", { relativePath: "active_users.sql" })).toEqual({
      item: ACTIVE_USERS_ENVELOPE,
    });
    expect(await tools.callJson("localdb_get", { relativePath: "missing.sql" })).toEqual({
      item: null,
    });
  });

  it("get reads only a .sql file: another file in the folder is refused, not returned as SQL", async () => {
    await writeFile(join(dir, "notes.txt"), "a note, not a query", "utf8");
    await writeFile(join(dir, "UPPER.SQL"), "SELECT 2;", "utf8");
    await expect(tools.call("localdb_get", { relativePath: "notes.txt" })).rejects.toThrow(
      "Not a saved query (.sql): notes.txt",
    );
    const upper = (await tools.callJson("localdb_get", { relativePath: "UPPER.SQL" })) as {
      item: Envelope | null;
    };
    expect(upper.item?.["sql"]).toBe("SELECT 2;");
  });

  it("get refuses a path that escapes the scripts dir", async () => {
    await expect(
      tools.call("localdb_get", { relativePath: join("..", "elsewhere.sql") }),
    ).rejects.toThrow("path escapes the configured local DB scripts dir");
  });

  it("search matches title, path and SQL text, case-insensitively, within the limit", async () => {
    const paths = async (query: string, limit?: number): Promise<unknown[]> => {
      const out = (await tools.callJson("localdb_search", {
        query,
        ...(limit === undefined ? {} : { limit }),
      })) as { matches: Envelope[] };
      return out.matches.map((m) => m["relativePath"]).sort();
    };
    expect(await paths("ACTIVE_users")).toEqual(["active_users.sql"]);
    expect(await paths("finance")).toEqual([join("finance", "Revenue.SQL")]);
    expect(await paths("sum(amount)")).toEqual([join("finance", "Revenue.SQL")]);
    expect(await paths("select")).toHaveLength(2);
    expect(await paths("select", 1)).toHaveLength(1);
    expect(await paths("drop table")).toEqual([]);
  });

  it("a LOCALDB_SCRIPTS_DIR that does not exist is an error naming it, not an empty list", async () => {
    const missing = join(dir, "no-such-folder");
    process.env["LOCALDB_SCRIPTS_DIR"] = missing;
    await expect(tools.call("localdb_list", {})).rejects.toThrow(
      `The folder ${missing} (set by LOCALDB_SCRIPTS_DIR) does not exist`,
    );
  });

  it("every tool refuses when LOCALDB_SCRIPTS_DIR is unset", async () => {
    delete process.env["LOCALDB_SCRIPTS_DIR"];
    for (const [name, args] of [
      ["localdb_list", {}],
      ["localdb_get", { relativePath: "a.sql" }],
      ["localdb_search", { query: "a" }],
    ] as const) {
      await expect(tools.call(name, args)).rejects.toThrow("LOCALDB_SCRIPTS_DIR is not set");
    }
  });
});

describe("scanSavedQueries — size bound", () => {
  it("skips a .sql file over 2 MiB, even one holding valid SQL", async () => {
    // Real SQL padded with whitespace: it would be returned if it were read at all.
    const big = `SELECT 1;${" ".repeat(2 * 1024 * 1024)}`;
    await writeFile(join(dir, "huge.sql"), big, "utf8");
    expect((await scanSavedQueries()).map((q) => q.relativePath).sort()).toEqual([
      "active_users.sql",
      join("finance", "Revenue.SQL"),
    ]);
  });

  const OVER = "it is over 2 MiB, and a saved query larger than that is not read";

  async function writeHuge(...segments: string[]): Promise<void> {
    await writeFile(join(dir, ...segments), `SELECT 1;${" ".repeat(2 * 1024 * 1024)}`, "utf8");
  }

  it("list and search name the file they left out for its size", async () => {
    await writeHuge("finance", "huge.sql");
    const skipped = [{ relativePath: join("finance", "huge.sql"), reason: OVER }];
    const listed = (await tools.callJson("localdb_list")) as {
      items: Envelope[];
      skipped?: unknown;
    };
    expect(listed.items.map((q) => q["relativePath"]).sort()).toEqual([
      "active_users.sql",
      join("finance", "Revenue.SQL"),
    ]);
    expect(listed.skipped).toEqual(skipped);
    const found = (await tools.callJson("localdb_search", { query: "select" })) as {
      skipped?: unknown;
    };
    expect(found.skipped).toEqual(skipped);
  });

  it("a folder with nothing left out has no `skipped` field, and a blank file is not reported", async () => {
    await writeFile(join(dir, "blank.sql"), "  \n", "utf8");
    const listed = (await tools.callJson("localdb_list")) as Record<string, unknown>;
    expect(Object.keys(listed)).toEqual(["items"]);
    const found = (await tools.callJson("localdb_search", { query: "select" })) as Record<
      string,
      unknown
    >;
    expect(Object.keys(found)).toEqual(["matches"]);
  });

  it("get says a file is over the size bound, instead of item: null", async () => {
    await writeHuge("huge.sql");
    await expect(tools.call("localdb_get", { relativePath: "huge.sql" })).rejects.toThrow(
      `huge.sql could not be read: ${OVER}`,
    );
  });

  it("get still answers item: null for a path with nothing at it, and for a blank file", async () => {
    await writeFile(join(dir, "blank.sql"), "", "utf8");
    expect(await getSavedQuery("nope.sql")).toBeNull();
    expect(await tools.callJson("localdb_get", { relativePath: "blank.sql" })).toEqual({
      item: null,
    });
  });
});
