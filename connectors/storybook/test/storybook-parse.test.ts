import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  filterStories,
  loadStories,
  parseStorybookIndex,
  type StorybookStory,
  storybookDir,
} from "../src/storybook-parse.ts";

describe("parseStorybookIndex", () => {
  test("parses v7 entries and legacy v6 stories", () => {
    expect(parseStorybookIndex({ entries: { a: { id: "a", title: "T", name: "N" } } })).toEqual([
      { id: "a", title: "T", name: "N", importPath: null, tags: [], entryType: null },
    ]);
    expect(
      parseStorybookIndex({ stories: { b: { id: "b", kind: "K", story: "S" } } })[0]?.title,
    ).toBe("K");
  });

  test("returns [] for an unknown shape", () => {
    expect(parseStorybookIndex({ x: 1 })).toEqual([]);
    expect(parseStorybookIndex(null)).toEqual([]);
  });
});

describe("storybookDir", () => {
  test("throws when STORYBOOK_DIR is unset", () => {
    const prev = process.env["STORYBOOK_DIR"];
    delete process.env["STORYBOOK_DIR"];
    expect(() => storybookDir()).toThrow();
    if (prev !== undefined) {
      process.env["STORYBOOK_DIR"] = prev;
    }
  });
});

describe("filterStories", () => {
  const stories: StorybookStory[] = [
    {
      id: "button--primary",
      title: "Components/Button",
      name: "Primary",
      importPath: null,
      tags: ["a11y"],
      entryType: "story",
    },
    {
      id: "card--default",
      title: "Components/Card",
      name: "Default",
      importPath: null,
      tags: [],
      entryType: "story",
    },
  ];
  test("matches id / title / name / tags; empty query returns all", () => {
    expect(filterStories(stories, "button")).toHaveLength(1);
    expect(filterStories(stories, "card")).toHaveLength(1);
    expect(filterStories(stories, "primary")).toHaveLength(1);
    expect(filterStories(stories, "a11y")).toHaveLength(1);
    expect(filterStories(stories, "  ")).toHaveLength(2);
    expect(filterStories(stories, "nope")).toHaveLength(0);
  });

  test("searches a story with no title or name by its id and tags", () => {
    const untitled: StorybookStory = {
      id: "legacy--story",
      title: null,
      name: null,
      importPath: null,
      tags: ["deprecated"],
      entryType: "story",
    };
    expect(filterStories([untitled], "legacy")).toEqual([untitled]);
    expect(filterStories([untitled], "deprecated")).toEqual([untitled]);
    expect(filterStories([untitled], "components")).toEqual([]);
  });
});

describe("loadStories (real fs)", () => {
  let dir: string;
  let prev: string | undefined;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "nimbus-storybook-parse-"));
    prev = process.env["STORYBOOK_DIR"];
    process.env["STORYBOOK_DIR"] = dir;
  });
  afterEach(async () => {
    if (prev === undefined) {
      delete process.env["STORYBOOK_DIR"];
    } else {
      process.env["STORYBOOK_DIR"] = prev;
    }
    await rm(dir, { recursive: true, force: true });
  });

  test("reads index.json under the configured dir", async () => {
    await writeFile(
      join(dir, "index.json"),
      JSON.stringify({
        v: 5,
        entries: { "b--p": { id: "b--p", title: "Button", name: "Primary" } },
      }),
      "utf8",
    );
    const stories = await loadStories();
    expect(stories).toHaveLength(1);
    expect(stories[0]?.title).toBe("Button");
  });

  test("a folder with no manifest is an error that names the folder and its variable", async () => {
    await expect(loadStories()).rejects.toThrow(
      `No index.json or stories.json in the folder ${dir} (set by STORYBOOK_DIR)`,
    );
  });

  test("a folder that does not exist, and a file given as the folder, each say so", async () => {
    const missing = join(dir, "no-such-folder");
    process.env["STORYBOOK_DIR"] = missing;
    await expect(loadStories()).rejects.toThrow(
      `The folder ${missing} (set by STORYBOOK_DIR) does not exist`,
    );
    const file = join(dir, "a-file.txt");
    await writeFile(file, "x", "utf8");
    process.env["STORYBOOK_DIR"] = file;
    await expect(loadStories()).rejects.toThrow(
      `${file} (set by STORYBOOK_DIR) is a file, not a folder`,
    );
  });

  test("a manifest that is not JSON is named, unless the other manifest can be read", async () => {
    await writeFile(join(dir, "index.json"), "<html>not json</html>", "utf8");
    await expect(loadStories()).rejects.toThrow(`${join(dir, "index.json")} is not valid JSON`);

    await writeFile(
      join(dir, "stories.json"),
      JSON.stringify({ v: 3, stories: { "a--b": { id: "a--b", kind: "A", story: "B" } } }),
      "utf8",
    );
    expect((await loadStories()).map((s) => s.id)).toEqual(["a--b"]);
  });

  test("a manifest that is there but cannot be read is not reported as missing", async () => {
    // A folder under the manifest's name: the read fails, and not because nothing is there. The
    // same branch answers a file the process may not read.
    await mkdir(join(dir, "index.json"));
    const unreadable = new RegExp(
      `^${escapeRegExp(join(dir, "index.json"))} could not be read \\(E[A-Z]+\\)$`,
    );
    await expect(loadStories()).rejects.toThrow(unreadable);

    // The other manifest is still tried, and used when it can be read.
    await writeFile(
      join(dir, "stories.json"),
      JSON.stringify({ v: 3, stories: { "a--b": { id: "a--b", kind: "A", story: "B" } } }),
      "utf8",
    );
    expect((await loadStories()).map((s) => s.id)).toEqual(["a--b"]);
  });
});

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
