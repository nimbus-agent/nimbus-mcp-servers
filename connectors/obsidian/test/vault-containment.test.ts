// Vault discovery and keeping every path inside its vault.

import { afterAll, afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CapturedTools } from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import {
  configureVaults,
  type DailyNoteReply,
  dailyVault,
  NOTE_A,
  NOTE_B,
  outsideDir,
  removeTempDirs,
  tempDirs,
  vault,
} from "./vault-fixtures.ts";

afterAll(removeTempDirs);

beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
  const root = vault({
    "alpha.md": NOTE_A,
    "nested/beta.md": NOTE_B,
    "notes.txt": "not a markdown note",
  });
  configureVaults(root);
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

/**
 * A directory link at `link` to `target`. A junction, so making one needs no privilege on
 * Windows; on macOS and Linux the type is ignored and it is an ordinary directory symlink. So
 * every directory-link test below runs on all three systems.
 */
function dirLink(target: string, link: string): void {
  symlinkSync(target, link, "junction");
}

/**
 * Whether this process may create a FILE symlink. Windows refuses one without Developer Mode or
 * the SeCreateSymbolicLink privilege (EPERM), and a junction cannot point at a file, so the one
 * test that needs a file link is skipped exactly when the OS refuses to make one.
 */
const canLinkFiles: boolean = (() => {
  const dir = mkdtempSync(join(tmpdir(), "obsidian-probe-"));
  tempDirs.push(dir);
  writeFileSync(join(dir, "t"), "", "utf8");
  try {
    symlinkSync(join(dir, "t"), join(dir, "l"), "file");
    return true;
  } catch {
    return false;
  }
})();

describe("daily notes: realpath containment", () => {
  it("refuses an append whose daily-notes folder is a link out of the vault, writing nothing there", async () => {
    const outside = outsideDir();
    const { root, configured, id } = await dailyVault({ folder: "Journal" });
    dirLink(outside, join(root, "Journal"));
    await expect(
      configured.call("obsidian_append_to_daily_note", {
        vault_id: id,
        content: "escaped",
        date_iso: "2026-04-01",
      }),
    ).rejects.toThrow("Path escapes vault: Journal/2026-04-01.md");
    expect(readdirSync(outside)).toEqual([]);
  });

  it("refuses an append whose folder passes THROUGH a link out of the vault, creating nothing", async () => {
    const outside = outsideDir();
    const { root, configured, id } = await dailyVault({ folder: "Linked/deeper/Journal" });
    dirLink(outside, join(root, "Linked"));
    await expect(
      configured.call("obsidian_append_to_daily_note", {
        vault_id: id,
        content: "escaped",
        date_iso: "2026-04-02",
      }),
    ).rejects.toThrow("Path escapes vault");
    // The check runs before mkdir, so not even the folders were created outside.
    expect(readdirSync(outside)).toEqual([]);
  });

  it("refuses the read of a daily note reached through a link out of the vault", async () => {
    const outside = outsideDir();
    writeFileSync(join(outside, "2026-04-03.md"), "secret outside the vault", "utf8");
    const { root, configured, id } = await dailyVault({ folder: "Journal" });
    dirLink(outside, join(root, "Journal"));
    await expect(
      configured.call("obsidian_daily_note_get", { vault_id: id, date_iso: "2026-04-03" }),
    ).rejects.toThrow("Path escapes vault: Journal/2026-04-03.md");
  });

  it("refuses a daily-notes folder that climbs out with ..", async () => {
    const { configured, id } = await dailyVault({ folder: "../outside" });
    await expect(
      configured.call("obsidian_append_to_daily_note", {
        vault_id: id,
        content: "escaped",
        date_iso: "2026-04-04",
      }),
    ).rejects.toThrow("Path escapes vault");
    await expect(
      configured.call("obsidian_daily_note_get", { vault_id: id, date_iso: "2026-04-04" }),
    ).rejects.toThrow("Path escapes vault");
  });

  it("refuses a daily-notes folder that is a dangling link", async () => {
    const { root, configured, id } = await dailyVault({ folder: "Journal" });
    const gone = outsideDir();
    dirLink(gone, join(root, "Journal"));
    rmSync(gone, { recursive: true, force: true });
    await expect(
      configured.call("obsidian_append_to_daily_note", {
        vault_id: id,
        content: "x",
        date_iso: "2026-04-05",
      }),
    ).rejects.toThrow("Path escapes vault");
  });

  it("allows a link that stays inside the vault, for the append and the read", async () => {
    const { root, configured, id } = await dailyVault({ folder: "Journal" });
    mkdirSync(join(root, "real", "journal"), { recursive: true });
    dirLink(join(root, "real", "journal"), join(root, "Journal"));
    await configured.call("obsidian_append_to_daily_note", {
      vault_id: id,
      content: "kept inside",
      date_iso: "2026-04-06",
    });
    expect(readFileSync(join(root, "real", "journal", "2026-04-06.md"), "utf8")).toBe(
      "kept inside",
    );
    const out = (await configured.callJson("obsidian_daily_note_get", {
      vault_id: id,
      date_iso: "2026-04-06",
    })) as DailyNoteReply;
    expect(out).toMatchObject({ exists: true, tail: "kept inside" });
  });

  it.skipIf(!canLinkFiles)(
    "refuses a daily note that is itself a file link out of the vault",
    async () => {
      const target = join(outsideDir(), "target.md");
      writeFileSync(target, "outside", "utf8");
      const { root, configured, id } = await dailyVault(undefined);
      symlinkSync(target, join(root, "2026-04-07.md"), "file");
      await expect(
        configured.call("obsidian_append_to_daily_note", {
          vault_id: id,
          content: "escaped",
          date_iso: "2026-04-07",
        }),
      ).rejects.toThrow("Path escapes vault: 2026-04-07.md");
      await expect(
        configured.call("obsidian_daily_note_get", { vault_id: id, date_iso: "2026-04-07" }),
      ).rejects.toThrow("Path escapes vault: 2026-04-07.md");
      expect(readFileSync(target, "utf8")).toBe("outside");
    },
  );
});

describe("obsidian_get, obsidian_list and obsidian_search: realpath containment", () => {
  /** A vault holding `kept.md`, and `linked`: a directory link to an outside folder with a secret note. */
  function vaultWithOutsideLink(): { root: string; configured: CapturedTools } {
    const outside = outsideDir();
    writeFileSync(join(outside, "secret.md"), "# Secret\n\nneedle outside the vault\n", "utf8");
    const root = vault({ "kept.md": "# Kept\n\nneedle inside\n" });
    dirLink(outside, join(root, "linked"));
    return { root, configured: configureVaults(root) };
  }

  it("refuses obsidian_get through a directory link (a junction on Windows) out of the vault", async () => {
    const { root, configured } = vaultWithOutsideLink();
    await expect(
      configured.call("obsidian_get", { vault: root, path: "linked/secret.md" }),
    ).rejects.toThrow("Path escapes vault: linked/secret.md");
  });

  it("refuses obsidian_get by id through the same link", async () => {
    const { configured } = vaultWithOutsideLink();
    const listed = (await configured.callJson("obsidian_list", {})) as { id: string }[];
    const vaultPart = (listed[0]?.id ?? "").split("#")[0] ?? "";
    await expect(
      configured.call("obsidian_get", { id: `${vaultPart}#linked/secret.md` }),
    ).rejects.toThrow("Path escapes vault: linked/secret.md");
  });

  it("refuses obsidian_get with .. out of the vault, naming the path", async () => {
    const outside = outsideDir();
    writeFileSync(join(outside, "secret.md"), "# Secret\n", "utf8");
    const root = vault({ "kept.md": "# Kept\n" });
    const rel = `../${outside.split(/[\\/]/).at(-1) ?? ""}/secret.md`;
    await expect(
      configureVaults(root).call("obsidian_get", { vault: root, path: rel }),
    ).rejects.toThrow(`Path escapes vault: ${rel}`);
  });

  it("refuses obsidian_get through a dangling link", async () => {
    const root = vault({ "kept.md": "# Kept\n" });
    const gone = outsideDir();
    dirLink(gone, join(root, "broken"));
    rmSync(gone, { recursive: true, force: true });
    await expect(
      configureVaults(root).call("obsidian_get", { vault: root, path: "broken/x.md" }),
    ).rejects.toThrow("Path escapes vault: broken/x.md");
  });

  it.skipIf(!canLinkFiles)(
    "refuses obsidian_get of a note that is a file symlink out of the vault",
    async () => {
      const target = join(outsideDir(), "secret.md");
      writeFileSync(target, "# Secret\n", "utf8");
      const root = vault({ "kept.md": "# Kept\n" });
      symlinkSync(target, join(root, "alias.md"), "file");
      await expect(
        configureVaults(root).call("obsidian_get", { vault: root, path: "alias.md" }),
      ).rejects.toThrow("Path escapes vault: alias.md");
    },
  );

  it("still reads a note through a link that stays inside the vault", async () => {
    const root = vault({ "real/inner.md": "# Inner\n" });
    dirLink(join(root, "real"), join(root, "alias"));
    const note = (await configureVaults(root).callJson("obsidian_get", {
      vault: root,
      path: "alias/inner.md",
    })) as { title: string };
    expect(note.title).toBe("Inner");
  });

  it("does not list or search notes behind a link out of the vault", async () => {
    const { configured } = vaultWithOutsideLink();
    const listed = (await configured.callJson("obsidian_list", {})) as { path: string }[];
    expect(listed.map((n) => n.path)).toEqual(["kept.md"]);
    const hits = (await configured.callJson("obsidian_search", { query: "needle" })) as {
      path: string;
    }[];
    expect(hits.map((h) => h.path)).toEqual(["kept.md"]);
  });
});

// `obsidian_list` and `obsidian_search` keep to the vault's notes. `obsidian_get` read any file
// in the vault: `.obsidian/plugins/*/data.json` is where sync and publishing plugins keep tokens.
describe("obsidian_get reads notes only, as obsidian_list lists them", () => {
  function vaultWithOtherFiles(): { root: string; configured: CapturedTools } {
    const root = vault({
      "alpha.md": NOTE_A,
      "sub/deep note.md": NOTE_B,
      "UPPER.MD": "# Upper\n",
      "not-a-note.txt": "plain text",
      ".obsidian/daily-notes.json": '{"folder":"Daily"}',
      ".obsidian/plugins/sync/data.json": '{"token":"secret-value"}',
      ".obsidian/hidden.md": "# Hidden\n\nsecret-value\n",
      ".git/notes.md": "# Git internals\n",
    });
    return { root, configured: configureVaults(root) };
  }

  it.each([
    "not-a-note.txt",
    ".obsidian/daily-notes.json",
    ".obsidian/plugins/sync/data.json",
    ".obsidian/hidden.md",
    ".git/notes.md",
    ".OBSIDIAN/plugins/sync/data.json",
    "sub/../.obsidian/hidden.md",
  ])("refuses %s by vault and path, quoting nothing from it", async (path) => {
    const { root, configured } = vaultWithOtherFiles();
    const failure = await configured.call("obsidian_get", { vault: root, path }).then(
      () => undefined,
      (err: unknown) => err,
    );
    expect((failure as Error).message).toBe(`Not a note in this vault: ${path}`);
  });

  it.skipIf(process.platform !== "win32")(
    "refuses the settings folder spelled with a trailing dot, which Windows opens as the folder",
    async () => {
      const { root, configured } = vaultWithOtherFiles();
      await expect(
        configured.call("obsidian_get", { vault: root, path: ".obsidian./hidden.md" }),
      ).rejects.toThrow(/Not a note in this vault|Note not found/);
    },
  );

  it("refuses a note in the settings folder reached through a link inside the vault", async () => {
    const { root, configured } = vaultWithOtherFiles();
    dirLink(join(root, ".obsidian"), join(root, "settings"));
    await expect(
      configured.call("obsidian_get", { vault: root, path: "settings/hidden.md" }),
    ).rejects.toThrow("Not a note in this vault: settings/hidden.md");
  });

  it("refuses the same files by id", async () => {
    const { configured } = vaultWithOtherFiles();
    const listed = (await configured.callJson("obsidian_list", {})) as { id: string }[];
    const vaultPart = (listed[0]?.id ?? "").split("#")[0] ?? "";
    await expect(
      configured.call("obsidian_get", { id: `${vaultPart}#.obsidian/plugins/sync/data.json` }),
    ).rejects.toThrow("Not a note in this vault: .obsidian/plugins/sync/data.json");
  });

  it("still reads every note obsidian_list returns, whatever the case of .md", async () => {
    const { configured } = vaultWithOtherFiles();
    const listed = (await configured.callJson("obsidian_list", {})) as { id: string }[];
    expect(listed.map((n) => n.id.split("#")[1]).sort()).toEqual([
      "UPPER.MD",
      "alpha.md",
      "sub/deep note.md",
    ]);
    for (const { id } of listed) {
      expect(((await configured.callJson("obsidian_get", { id })) as { id: string }).id).toBe(id);
    }
  });

  it("lists no note from a settings folder spelled in another case, so every listed note reads", async () => {
    // The walk matched the folder's name exactly and the read matched it in any case, so a note
    // under `.OBSIDIAN` was listed and then refused by the id the list gave it.
    const root = vault({ "alpha.md": NOTE_A, "sub/.OBSIDIAN/kept.md": "# Kept by a plugin\n" });
    const configured = configureVaults(root);
    const listed = (await configured.callJson("obsidian_list", {})) as { id: string }[];
    expect(listed.map((n) => n.id.split("#")[1])).toEqual(["alpha.md"]);
    await expect(
      configured.call("obsidian_get", { vault: root, path: "sub/.OBSIDIAN/kept.md" }),
    ).rejects.toThrow("Not a note in this vault: sub/.OBSIDIAN/kept.md");
  });

  it("reads a note of a vault nested in this one by path, which the list gives under its own vault", async () => {
    const outer = vault({ "outer.md": "# Outer\n", "team/inner.md": "# Inner\n" });
    mkdirSync(join(outer, "team", ".obsidian"));
    const configured = configureVaults(outer);
    const got = (await configured.callJson("obsidian_get", {
      vault: outer,
      path: "team/inner.md",
    })) as { id: string; path: string; title: string };
    expect(got.title).toBe("Inner");
    // The reply names the vault that was asked, so its id is not the one the list gives the note.
    expect(got.path).toBe("team/inner.md");
    const listed = (await configured.callJson("obsidian_list", {})) as {
      id: string;
      path: string;
    }[];
    expect(listed.find((n) => n.path === "inner.md")?.id).toBeDefined();
    expect(listed.map((n) => n.id)).not.toContain(got.id);
  });

  // A backslash separates folders on Windows only. Elsewhere it is a character of a file's
  // name, so the same request names a file that is not there; both halves are held, each on
  // the platforms where it is true.
  it.skipIf(process.platform !== "win32")(
    "gives a note reached with backslashes the id it is listed under (Windows)",
    async () => {
      const { root, configured } = vaultWithOtherFiles();
      const listed = (await configured.callJson("obsidian_list", {})) as { id: string }[];
      const got = (await configured.callJson("obsidian_get", {
        vault: root,
        path: "sub\\deep note.md",
      })) as { id: string; path: string };
      expect(got.path).toBe("sub/deep note.md");
      expect(listed.map((n) => n.id)).toContain(got.id);
    },
  );

  it.skipIf(process.platform === "win32")(
    "reads a backslash as part of the file name where it is one (not Windows)",
    async () => {
      const { root, configured } = vaultWithOtherFiles();
      const failure = await configured
        .call("obsidian_get", { vault: root, path: "sub\\deep note.md" })
        .then(
          () => undefined,
          (err: unknown) => err,
        );
      expect((failure as Error).message).toBe("Note not found: sub\\deep note.md");
    },
  );

  it.skipIf(process.platform === "win32")(
    "reads the file whose name holds a backslash, not the note in the folder (not Windows)",
    async () => {
      // The path was turned to forward slashes before the read, so this request opened
      // `sub/deep note.md`, another note, and the list gave the file an id that named that one.
      const { root, configured } = vaultWithOtherFiles();
      writeFileSync(join(root, "sub\\deep note.md"), "# Backslash In The Name\n", "utf8");
      const got = (await configured.callJson("obsidian_get", {
        vault: root,
        path: "sub\\deep note.md",
      })) as { id: string; path: string; title: string };
      expect(got.title).toBe("Backslash In The Name");
      expect(got.path).toBe("sub\\deep note.md");
      const listed = (await configured.callJson("obsidian_list", {})) as { id: string }[];
      expect(listed.map((n) => n.id)).toContain(got.id);
      const inFolder = (await configured.callJson("obsidian_get", {
        vault: root,
        path: "sub/deep note.md",
      })) as { title: string };
      expect(inFolder.title).toBe("Beta Note");
    },
  );

  it("says a missing note is not found, without the folder it looked in", async () => {
    const { root, configured } = vaultWithOtherFiles();
    const failure = await configured.call("obsidian_get", { vault: root, path: "nope.md" }).then(
      () => undefined,
      (err: unknown) => err,
    );
    expect((failure as Error).message).toBe("Note not found: nope.md");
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
