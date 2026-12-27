import { describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { assertWithinDir, byExtension, walkFiles } from "./walk-files.ts";

/** A directory tree from a map of relative path → contents. */
function tree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "walk-"));
  for (const [rel, body] of Object.entries(files)) {
    const abs = join(root, ...rel.split("/"));
    mkdirSync(abs.slice(0, abs.lastIndexOf(sep)), { recursive: true });
    writeFileSync(abs, body, "utf8");
  }
  return root;
}

// The trees are left in the OS temp dir: they are a few empty files each, and a
// recursive delete would have to reason about the symlink one test creates.

const all = { maxFiles: 1000, maxDepth: 12 };

describe("walkFiles", () => {
  it("finds files at every depth within the limit", async () => {
    const root = tree({ "a.json": "{}", "one/b.json": "{}", "one/two/c.json": "{}" });
    const found = await walkFiles(root, { ...all, select: byExtension(".json") });
    expect(found).toHaveLength(3);
  });

  it("throws when the root itself is missing, naming it and the variable it came from", async () => {
    // An empty list here read as "the folder holds nothing": a mistyped path looked like success.
    // (An unreadable SUBdirectory is still a skip: see the next case.)
    const missing = join(tmpdir(), "walk-does-not-exist-12345");
    await expect(walkFiles(missing, { ...all, select: byExtension(".json") })).rejects.toThrow(
      `The folder ${missing} does not exist`,
    );
    await expect(
      walkFiles(missing, { ...all, select: byExtension(".json"), rootSetBy: "SOME_DIR" }),
    ).rejects.toThrow(`The folder ${missing} (set by SOME_DIR) does not exist`);
  });

  it("throws when the root is a file", async () => {
    const root = tree({ "a.json": "{}" });
    const file = join(root, "a.json");
    await expect(
      walkFiles(file, { ...all, select: byExtension(".json"), rootSetBy: "SOME_DIR" }),
    ).rejects.toThrow(`${file} (set by SOME_DIR) is a file, not a folder`);
  });

  it("names the system's code for a root it cannot read for another reason", async () => {
    // A NUL in a path is refused by the runtime on every platform.
    const bad = join(tmpdir(), "walk-\0-bad");
    await expect(walkFiles(bad, { ...all, select: byExtension(".json") })).rejects.toThrow(
      /^The folder .* cannot be read \(ERR_[A-Z_]+\)$/s,
    );
  });

  it("an existing, empty root is still an empty list", async () => {
    const root = tree({ "sub/x.txt": "x" });
    expect(await walkFiles(join(root, "sub"), { ...all, select: byExtension(".json") })).toEqual(
      [],
    );
  });

  it("keeps the results found before an unreadable subdirectory", async () => {
    const root = tree({ "keep.json": "{}", "sub/inner.json": "{}" });
    // `sub` is replaced by a FILE, so `readdir` on it throws exactly as it does
    // for a directory the process may not read.
    writeFileSync(join(root, "sub-not-a-dir"), "x", "utf8");
    const found = await walkFiles(root, { ...all, select: byExtension(".json") });
    expect(found).toHaveLength(2);
  });

  it("stops descending past maxDepth", async () => {
    const root = tree({ "a.json": "{}", "one/b.json": "{}", "one/two/c.json": "{}" });
    const depth0 = await walkFiles(root, { ...all, maxDepth: 0, select: byExtension(".json") });
    expect(depth0.map((p) => p.endsWith("a.json"))).toEqual([true]);

    const depth1 = await walkFiles(root, { ...all, maxDepth: 1, select: byExtension(".json") });
    expect(depth1).toHaveLength(2);
  });

  it("stops at maxFiles", async () => {
    const root = tree(
      Object.fromEntries([...Array(10).keys()].map((i) => [`f${String(i)}.json`, "{}"])),
    );
    expect(
      await walkFiles(root, { ...all, maxFiles: 4, select: byExtension(".json") }),
    ).toHaveLength(4);
  });

  it("stops at maxFiles across nested directories too", async () => {
    const root = tree({
      "a.json": "{}",
      "one/b.json": "{}",
      "one/c.json": "{}",
      "one/two/d.json": "{}",
    });
    expect(
      await walkFiles(root, { ...all, maxFiles: 2, select: byExtension(".json") }),
    ).toHaveLength(2);
  });

  it("does not follow symlinked directories, so a cycle cannot diverge", async () => {
    const root = tree({ "a.json": "{}", "sub/b.json": "{}" });
    try {
      symlinkSync(root, join(root, "sub", "loop"), "dir");
    } catch {
      return; // symlink creation needs privileges on some Windows configs
    }
    expect(await walkFiles(root, { ...all, select: byExtension(".json") })).toHaveLength(2);
  });

  it("keeps only what `select` returns, and passes the full path", async () => {
    const root = tree({ "a.json": "{}", "b.sql": "SELECT 1", "c.txt": "x" });
    const found = await walkFiles(root, {
      ...all,
      select: (entry, full) =>
        entry.name.endsWith(".sql") ? { name: entry.name, full } : undefined,
    });
    expect(found).toHaveLength(1);
    expect(found[0]?.name).toBe("b.sql");
    expect(found[0]?.full.endsWith(`${sep}b.sql`)).toBe(true);
  });
});

describe("byExtension", () => {
  it("matches case-insensitively", async () => {
    const root = tree({ "A.JSON": "{}", "b.json": "{}" });
    expect(await walkFiles(root, { ...all, select: byExtension(".json") })).toHaveLength(2);
  });

  it("accepts several extensions", async () => {
    const root = tree({ "a.csv": "", "b.tsv": "", "c.txt": "" });
    expect(await walkFiles(root, { ...all, select: byExtension(".csv", ".tsv") })).toHaveLength(2);
  });

  it("keeps nothing when no extension matches", async () => {
    const root = tree({ "a.txt": "" });
    expect(await walkFiles(root, { ...all, select: byExtension(".json") })).toEqual([]);
  });
});

describe("assertWithinDir", () => {
  // `relative()` is pure path arithmetic, so none of these paths needs to exist.
  const root = resolve(tmpdir(), "nimbus-walk-guard-root");
  const what = "the configured test dir";

  it("accepts the root itself", () => {
    expect(() => assertWithinDir(root, root, what)).not.toThrow();
  });

  it("accepts a descendant at any depth", () => {
    expect(() => assertWithinDir(join(root, "a", "b", "c.json"), root, what)).not.toThrow();
  });

  it("refuses a path that climbs out, naming the directory", () => {
    expect(() => assertWithinDir(resolve(root, "..", "evil.json"), root, what)).toThrow(
      "path escapes the configured test dir",
    );
  });

  it("refuses a sibling that merely shares the root's name as a prefix", () => {
    // A string-prefix check would wave `<root>-evil` through; relative() is `../<root>-evil`.
    expect(() => assertWithinDir(`${root}-evil${sep}x.json`, root, what)).toThrow(
      "path escapes the configured test dir",
    );
  });

  it("fails closed on a child whose own name begins with `..`", () => {
    expect(() => assertWithinDir(join(root, "..cache", "x.json"), root, what)).toThrow(
      "path escapes",
    );
  });
});
