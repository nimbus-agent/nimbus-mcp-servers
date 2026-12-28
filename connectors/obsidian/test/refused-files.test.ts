// What a caller is told when the file system refuses a call: the note and the vault by name, never
// where the vault is on this computer. And a note that is removed while a vault is being read.

import { afterAll, afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import * as fs from "node:fs";
import { basename, join } from "node:path";
import type { CapturedTools } from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { withoutVaultRoots } from "../src/tools/vaults.ts";
import { configureVaults, removeTempDirs, vault } from "./vault-fixtures.ts";

const DAY = "2026-03-09";

let root: string;
let tools: CapturedTools;
let vaultId: string;

beforeEach(async () => {
  setConnectorMode("gateway");
  root = vault({ "alpha.md": "# Alpha\n\nfirst words\n", "beta.md": "# Beta\n\nfirst words\n" });
  tools = configureVaults(root);
  const listed = (await tools.callJson("obsidian_list", {})) as { vault_id: string }[];
  vaultId = listed[0]?.vault_id ?? "";
});

afterEach(() => {
  resetConnectorModeForTests();
});

afterAll(removeTempDirs);

/** Runs `body` while opening or reading `path` fails with `code`, worded as the runtime does. */
async function refusing<T>(path: string, code: string, body: () => Promise<T>): Promise<T> {
  const refusal = Object.assign(new Error(`${code}: refused, open '${path}'`), { code });
  const except = (original: unknown) =>
    ((...args: unknown[]) => {
      if (args[0] === path) throw refusal;
      return (original as (...a: unknown[]) => unknown)(...args);
    }) as never;
  // Taken before the spies stand in for them.
  const { readFileSync, openSync } = fs;
  const read = spyOn(fs, "readFileSync").mockImplementation(except(readFileSync));
  const open = spyOn(fs, "openSync").mockImplementation(except(openSync));
  try {
    return await body();
  } finally {
    read.mockRestore();
    open.mockRestore();
  }
}

async function messageOfFailure(tool: string, args: unknown): Promise<string> {
  return tools.call(tool, args).then(
    () => "the call resolved",
    (e: unknown) => (e as Error).message,
  );
}

describe("a refused file", () => {
  const cases: [tool: string, file: string, args: () => Record<string, unknown>][] = [
    ["obsidian_list", "alpha.md", () => ({})],
    ["obsidian_search", "alpha.md", () => ({ query: "first" })],
    ["obsidian_get", "alpha.md", () => ({ vault: vaultId, path: "alpha.md" })],
    [
      "obsidian_append_to_daily_note",
      `${DAY}.md`,
      () => ({ vault_id: vaultId, content: "a line", date_iso: DAY }),
    ],
    ["obsidian_daily_note_get", `${DAY}.md`, () => ({ vault_id: vaultId, date_iso: DAY })],
  ];

  it.each(cases)("%s names it inside its vault, and not the vault's folder", async (...one) => {
    const [tool, file, args] = one;
    const path = join(root, file);
    fs.writeFileSync(path, "# A note\n\nfirst words\n");

    const message = await refusing(path, "EACCES", () => messageOfFailure(tool, args()));

    expect(message).toBe(`EACCES: refused, open '${join(basename(root), file)}'`);
  });

  it("is named by the inner vault where one vault lies in another", async () => {
    const inner = join(root, "Projects", "Work");
    fs.mkdirSync(join(inner, ".obsidian"), { recursive: true });
    const note = join(inner, "a.md");
    fs.writeFileSync(note, "# A note\n");
    tools = configureVaults(root);

    const message = await refusing(note, "EACCES", () => messageOfFailure("obsidian_list", {}));

    expect(message).toBe(`EACCES: refused, open '${join("Work", "a.md")}'`);
  });

  it.each([
    ["a plain name", "Notes"],
    ["a quote in its name", 'Work "2026"'],
  ])("is named the same way in a JSON string, for a vault with %s", (_what, name) => {
    const asJson = (path: string): string => `Received ${JSON.stringify(path)}`;
    const entry = { id: vaultId, root: join(root, name), name };
    expect(withoutVaultRoots(asJson(join(entry.root, "alpha.md")), [entry])).toBe(
      asJson(join(name, "alpha.md")),
    );
  });
});

describe("a name no file can have", () => {
  it.each([
    ["with a null byte", "alpha\0.md"],
    ["longer than a file name may be", `${"a".repeat(300)}.md`],
  ])("%s is a note that is not there", async (_what, path) => {
    expect(await messageOfFailure("obsidian_get", { vault: vaultId, path })).toBe(
      `Note not found: ${path}`,
    );
  });
});

describe("a note removed after its folder was listed", () => {
  it("is left out of the list, and the others stay", async () => {
    const out = await refusing(join(root, "alpha.md"), "ENOENT", () =>
      tools.callJson("obsidian_list", {}),
    );
    expect((out as { path: string }[]).map((n) => n.path)).toEqual(["beta.md"]);
  });

  it("is left out of a search, and the others are searched", async () => {
    const out = await refusing(join(root, "alpha.md"), "ENOENT", () =>
      tools.callJson("obsidian_search", { query: "first words" }),
    );
    expect((out as { path: string }[]).map((n) => n.path)).toEqual(["beta.md"]);
  });
});

describe("the limit", () => {
  it.each([
    ["obsidian_list", {}],
    ["obsidian_search", { query: "first words" }],
  ])("%s reads no note after the last one it returns", async (tool, args) => {
    const read = spyOn(fs, "readFileSync");
    let out: unknown;
    let notesRead: string[];
    try {
      out = await tools.callJson(tool, { ...args, limit: 1 });
      notesRead = read.mock.calls.map(([path]) => String(path)).filter((p) => p.endsWith(".md"));
    } finally {
      read.mockRestore();
    }
    expect(out).toHaveLength(1);
    expect(notesRead).toHaveLength(1);
  });
});
