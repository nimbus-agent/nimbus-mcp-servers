// Finding the vaults under the configured folders, and walking their notes.

import { afterAll, afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import * as fs from "node:fs";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { CapturedTools } from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import {
  configureVaults,
  dirLink,
  outsideDir,
  removeTempDirs,
  tempDirs,
  vault,
} from "./vault-fixtures.ts";

afterAll(removeTempDirs);

beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
});

afterEach(() => {
  delete process.env["OBSIDIAN_VAULT_PATHS_JSON"];
  resetConnectorModeForTests();
});

describe("obsidian vault discovery and walking, at the edges", () => {
  it("titles a note without an H1 by its file name", async () => {
    const configured = configureVaults(vault({ "plain notes.md": "no heading here\n" }));
    const out = (await configured.callJson("obsidian_list", {})) as { title: string }[];
    expect(out.map((n) => n.title)).toEqual(["plain notes"]);
  });

  it("reports an empty snippet for a note that matched on its title alone", async () => {
    const configured = configureVaults(vault({ "Quarterly Review.md": "numbers only\n" }));
    const hits = (await configured.callJson("obsidian_search", { query: "quarterly" })) as {
      title: string;
      snippet: string;
    }[];
    expect(hits).toEqual([expect.objectContaining({ title: "Quarterly Review", snippet: "" })]);
  });

  it("keeps a nested vault's notes out of the vault that contains it", async () => {
    const outer = vault({ "outer.md": "# Outer\n", "team/inner.md": "# Inner\n" });
    mkdirSync(join(outer, "team", ".obsidian"));
    const configured = configureVaults(outer);
    const out = (await configured.callJson("obsidian_list", {})) as {
      vault_name: string;
      path: string;
    }[];
    // Discovery finds both vaults; each note is listed once, under the vault that owns it.
    expect(out.map((n) => `${n.vault_name}:${n.path}`).sort()).toEqual([
      `${outer.split(/[\\/]/).at(-1)}:outer.md`,
      "team:inner.md",
    ]);
  });

  it("ignores a configured path that is a file rather than a directory", async () => {
    const dir = mkdtempSync(join(tmpdir(), "obsidian-file-"));
    tempDirs.push(dir);
    const file = join(dir, "not-a-vault.md");
    writeFileSync(file, "# Not a vault\n", "utf8");
    const configured = configureVaults(file, vault({ "real.md": "# Real\n" }));
    const out = (await configured.callJson("obsidian_list", {})) as { path: string }[];
    expect(out.map((n) => n.path)).toEqual(["real.md"]);
  });

  it("lists nothing from a vault that is gone, or turned into a file, after discovery", async () => {
    const gone = vault({ "a.md": "# A\n" });
    const replaced = vault({ "b.md": "# B\n" });
    const configured = configureVaults(gone, replaced);
    rmSync(gone, { recursive: true, force: true });
    rmSync(replaced, { recursive: true, force: true });
    writeFileSync(replaced, "now a file", "utf8");
    expect((await configured.callJson("obsidian_list", {})) as unknown[]).toEqual([]);
  });

  /**
   * A link in `dir` whose target is gone. A junction rather than a plain symlink, so making one
   * needs no privilege on Windows; everywhere else the type is ignored and it is an ordinary
   * directory symlink.
   */
  function danglingLink(dir: string, name: string): void {
    const target = mkdtempSync(join(tmpdir(), "obsidian-gone-"));
    symlinkSync(target, join(dir, name), "junction");
    rmSync(target, { recursive: true, force: true });
  }

  it("skips a dangling link beside a vault while discovering vaults", async () => {
    const root = mkdtempSync(join(tmpdir(), "obsidian-root-"));
    tempDirs.push(root);
    mkdirSync(join(root, "team", ".obsidian"), { recursive: true });
    writeFileSync(join(root, "team", "plan.md"), "# Plan\n", "utf8");
    danglingLink(root, "broken");
    const out = (await configureVaults(root).callJson("obsidian_list", {})) as {
      vault_name: string;
      path: string;
    }[];
    expect(out.map((n) => `${n.vault_name}:${n.path}`)).toEqual(["team:plan.md"]);
  });

  it("skips a dangling link inside a vault while listing its notes", async () => {
    const root = vault({ "kept.md": "# Kept\n" });
    danglingLink(root, "broken");
    const out = (await configureVaults(root).callJson("obsidian_list", {})) as { path: string }[];
    expect(out.map((n) => n.path)).toEqual(["kept.md"]);
  });
});

describe("vault discovery does not follow links under a configured root", () => {
  /** Notes as `vault_name:path`, over every vault discovery found. */
  async function discovered(configured: CapturedTools): Promise<string[]> {
    const out = (await configured.callJson("obsidian_list", {})) as {
      vault_name: string;
      path: string;
    }[];
    return out.map((n) => `${n.vault_name}:${n.path}`).sort();
  }

  it("does not discover a vault outside the root reached through a junction or symlink", async () => {
    const outside = outsideDir();
    mkdirSync(join(outside, "elsewhere", ".obsidian"), { recursive: true });
    writeFileSync(join(outside, "elsewhere", "secret.md"), "# Secret\n", "utf8");

    const root = mkdtempSync(join(tmpdir(), "obsidian-root-"));
    tempDirs.push(root);
    mkdirSync(join(root, "team", ".obsidian"), { recursive: true });
    writeFileSync(join(root, "team", "plan.md"), "# Plan\n", "utf8");
    // A link straight to the outside vault, and one to a folder that CONTAINS it.
    dirLink(join(outside, "elsewhere"), join(root, "linked-vault"));
    dirLink(outside, join(root, "linked-parent"));

    expect(await discovered(configureVaults(root))).toEqual(["team:plan.md"]);
  });

  it("does not discover a vault inside the root twice through a link to it", async () => {
    const root = mkdtempSync(join(tmpdir(), "obsidian-root-"));
    tempDirs.push(root);
    mkdirSync(join(root, "team", ".obsidian"), { recursive: true });
    writeFileSync(join(root, "team", "plan.md"), "# Plan\n", "utf8");
    dirLink(join(root, "team"), join(root, "alias"));
    expect(await discovered(configureVaults(root))).toEqual(["team:plan.md"]);
  });
});

describe("obsidian vault discovery of a root that is not there", () => {
  const NO_VAULT = "No Obsidian vault was found from OBSIDIAN_VAULT_PATHS_JSON: ";

  it("says a configured path does not exist, instead of listing nothing", async () => {
    const missing = join(tmpdir(), "obsidian-never-created", "vault");
    const configured = configureVaults(missing);
    for (const [name, args] of [
      ["obsidian_list", {}],
      ["obsidian_search", { query: "a" }],
    ] as const) {
      const failure = await configured.call(name, args).then(
        () => undefined,
        (err: unknown) => err,
      );
      const message = (failure as Error).message;
      expect(message).toBe(`${NO_VAULT}entry 1 is not a folder that exists`);
      // By position only: a vault root is never repeated to a caller.
      expect(message).not.toContain("obsidian-never-created");
    }
  });

  it("says which entry is a file and which holds no vault, each by its position", async () => {
    const plain = mkdtempSync(join(tmpdir(), "obsidian-plain-"));
    tempDirs.push(plain);
    writeFileSync(join(plain, "note.md"), "# Not in a vault\n", "utf8");
    const file = join(plain, "note.md");
    await expect(configureVaults(file, plain).call("obsidian_list", {})).rejects.toThrow(
      `${NO_VAULT}entry 1 is a file, not a folder; ` +
        "entry 2 holds no vault (no folder under it has a .obsidian folder)",
    );
  });

  it("says an empty list of folders is empty", async () => {
    await expect(configureVaults().call("obsidian_list", {})).rejects.toThrow(
      `${NO_VAULT}the list is empty`,
    );
  });

  it("still lists the vaults it found when another entry gives none", async () => {
    const real = vault({ "a.md": "# A\n" });
    const configured = configureVaults(join(tmpdir(), "obsidian-never-created"), real);
    const out = (await configured.callJson("obsidian_list", {})) as { path: string }[];
    expect(out.map((n) => n.path)).toEqual(["a.md"]);
  });
});

describe("something that disappears while a folder is being read", () => {
  /**
   * Runs `body` with `lstat` answering "not there" for the first of `names` it is asked about, so
   * an entry is always left to come after it. A folder's entries come in no promised order.
   */
  async function firstVanishes<T>(
    names: readonly string[],
    body: () => Promise<T>,
  ): Promise<{ gone: string | undefined; out: T }> {
    const original = fs.lstatSync;
    let gone: string | undefined;
    const spy = spyOn(fs, "lstatSync").mockImplementation(((path: string) => {
      gone ??= names.find((name) => basename(path) === name);
      if (gone !== undefined && basename(path) === gone) {
        throw Object.assign(new Error(`ENOENT: ${path}`), { code: "ENOENT" });
      }
      return original(path);
    }) as typeof fs.lstatSync);
    try {
      const out = await body();
      return { gone, out };
    } finally {
      spy.mockRestore();
    }
  }

  it("leaves a note that was removed out of the list, and still lists the ones after it", async () => {
    const notes = ["one.md", "two.md"];
    const configured = configureVaults(vault({ "one.md": "# One\n", "two.md": "# Two\n" }));
    const { gone, out } = await firstVanishes(notes, () =>
      configured.callJson("obsidian_list", {}),
    );
    const listed = (out as { path: string }[]).map((n) => n.path);
    expect(listed).toEqual(notes.filter((name) => name !== gone));
    expect(listed).toHaveLength(1);
  });

  it("still discovers the other vaults when a folder is removed during discovery", async () => {
    const root = mkdtempSync(join(tmpdir(), "obsidian-root-"));
    tempDirs.push(root);
    const names = ["first", "second"];
    for (const name of names) {
      mkdirSync(join(root, name, ".obsidian"), { recursive: true });
      writeFileSync(join(root, name, "plan.md"), "# Plan\n", "utf8");
    }
    const { gone, out: configured } = await firstVanishes(names, async () => configureVaults(root));
    const notes = (await configured.callJson("obsidian_list", {})) as { vault_name: string }[];
    const found = notes.map((n) => n.vault_name);
    expect(found).toEqual(names.filter((name) => name !== gone));
    expect(found).toHaveLength(1);
  });
});
