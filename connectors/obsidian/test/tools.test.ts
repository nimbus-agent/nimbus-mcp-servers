import { afterAll, afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import * as fs from "node:fs";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { type CapturedTools, captureTools } from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { OBSIDIAN_TOOL_NAMES, registerObsidianTools } from "../src/tools.ts";
import { configureVaults, NOTE_A, NOTE_B, removeTempDirs, vault } from "./vault-fixtures.ts";

afterAll(removeTempDirs);

let roots: string[] = [];
let tools: CapturedTools;

function configure(...vaultRoots: string[]): CapturedTools {
  roots = vaultRoots;
  return configureVaults(...vaultRoots);
}

beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
  const root = vault({
    "alpha.md": NOTE_A,
    "nested/beta.md": NOTE_B,
    "notes.txt": "not a markdown note",
  });
  tools = configure(root);
});

afterEach(() => {
  delete process.env["OBSIDIAN_VAULT_PATHS_JSON"];
  resetConnectorModeForTests();
});

describe("registerObsidianTools", () => {
  it("registers exactly the tools it declares", () => {
    expect(tools.names().sort()).toEqual([...OBSIDIAN_TOOL_NAMES].sort());
  });

  it("refuses to register at all without OBSIDIAN_VAULT_PATHS_JSON", () => {
    // Vault discovery happens at REGISTRATION, so a tool can never be
    // registered against a path the operator never granted.
    delete process.env["OBSIDIAN_VAULT_PATHS_JSON"];
    expect(() => captureTools(registerObsidianTools)).toThrow(
      "OBSIDIAN_VAULT_PATHS_JSON is not set",
    );
  });

  it("rejects a vault list that is not a JSON array of strings", () => {
    process.env["OBSIDIAN_VAULT_PATHS_JSON"] = "{not json";
    expect(() => captureTools(registerObsidianTools)).toThrow("is not valid JSON");

    process.env["OBSIDIAN_VAULT_PATHS_JSON"] = '{"vault":"/x"}';
    expect(() => captureTools(registerObsidianTools)).toThrow("must be a JSON array of strings");

    process.env["OBSIDIAN_VAULT_PATHS_JSON"] = "[1, 2]";
    expect(() => captureTools(registerObsidianTools)).toThrow("must be a JSON array of strings");
  });
});

describe("obsidian_list", () => {
  it("lists every markdown note, at any depth, and nothing else", async () => {
    const out = (await tools.callJson("obsidian_list", {})) as { path: string }[];
    // The connector reports POSIX-style relative paths on every platform, so a
    // note id means the same thing wherever the vault is read.
    expect(out.map((n) => n.path).sort()).toEqual(["alpha.md", "nested/beta.md"]);
  });

  it("reports the H1 as the title", async () => {
    const out = (await tools.callJson("obsidian_list", {})) as { path: string; title: string }[];
    expect(out.find((n) => n.path === "alpha.md")?.title).toBe("Alpha Note");
  });

  it("filters by frontmatter tag", async () => {
    const tagged = (await tools.callJson("obsidian_list", { tag: "alpha" })) as { path: string }[];
    expect(tagged.map((n) => n.path)).toEqual(["alpha.md"]);

    // The tag as a person types it in a note: frontmatter lists it without the #.
    const hashed = (await tools.callJson("obsidian_list", { tag: "#alpha" })) as { path: string }[];
    expect(hashed.map((n) => n.path)).toEqual(["alpha.md"]);
    await expect(tools.call("obsidian_list", { tag: "#" })).rejects.toThrow("tag names no tag");

    const none = (await tools.callJson("obsidian_list", { tag: "absent" })) as unknown[];
    expect(none).toEqual([]);
  });

  it("honours the limit", async () => {
    expect((await tools.callJson("obsidian_list", { limit: 1 })) as unknown[]).toHaveLength(1);
  });

  it("lists across several configured vaults, and narrows to one on request", async () => {
    const second = vault({ "gamma.md": "# Gamma\n" });
    const multi = configure(roots[0] ?? "", second);
    const all = (await multi.callJson("obsidian_list", {})) as { path: string }[];
    expect(all.map((n) => n.path)).toContain("gamma.md");

    const only = (await multi.callJson("obsidian_list", { vault: second })) as { path: string }[];
    expect(only.map((n) => n.path)).toEqual(["gamma.md"]);
  });

  it("refuses an unknown vault rather than listing every vault", async () => {
    const err = await tools.call("obsidian_list", { vault: "no-such-vault" }).then(
      () => undefined,
      (e: unknown) => e as Error,
    );
    expect(err?.message).toContain("Unknown vault");
    expect(err?.message).toMatch(/Configured vault ids: [0-9a-f]{12} \(/u);
    expect(err?.message).not.toContain(roots[0] ?? "<unset>");
  });
});

describe("obsidian_get", () => {
  it("reads a note by (vault, path) and strips the frontmatter from the body", async () => {
    const note = (await tools.callJson("obsidian_get", {
      vault: roots[0],
      path: "alpha.md",
    })) as { title: string; body: string };
    expect(note.title).toBe("Alpha Note");
    expect(note.body).toContain("distributed systems");
    expect(note.body).not.toContain("tags:");
  });

  it("round-trips the id that obsidian_list reports", async () => {
    const listed = (await tools.callJson("obsidian_list", {})) as { id: string; path: string }[];
    const id = listed.find((n) => n.path === "alpha.md")?.id ?? "";
    expect(id).toMatch(/^obsidian:[0-9a-f]{12}#alpha\.md$/);
    const note = (await tools.callJson("obsidian_get", { id })) as { title: string };
    expect(note.title).toBe("Alpha Note");
  });

  it("requires either an id or both vault and path", async () => {
    await expect(tools.call("obsidian_get", {})).rejects.toThrow(
      "requires either `id` or both `vault` and `path`",
    );
    await expect(tools.call("obsidian_get", { vault: roots[0] })).rejects.toThrow(
      "requires either `id` or both `vault` and `path`",
    );
  });

  it("rejects a malformed id rather than guessing", async () => {
    await expect(tools.call("obsidian_get", { id: "not-an-obsidian-id" })).rejects.toThrow(
      "Invalid obsidian id",
    );
  });

  it("reports an unknown vault by name", async () => {
    await expect(
      tools.call("obsidian_get", { id: "obsidian:000000000000#alpha.md" }),
    ).rejects.toThrow("Vault not found");
    await expect(
      tools.call("obsidian_get", { vault: "/nowhere", path: "alpha.md" }),
    ).rejects.toThrow("Vault not found");
  });

  it("refuses a path that escapes the vault", async () => {
    // The guard that matters here: a note path is operator-supplied, and
    // `../../etc/passwd` must not be readable through a note-reading tool.
    await expect(
      tools.call("obsidian_get", { vault: roots[0], path: "../../../etc/passwd" }),
    ).rejects.toThrow();
  });
});

describe("obsidian_search", () => {
  it("matches the body, case-insensitively, and returns a snippet", async () => {
    const hits = (await tools.callJson("obsidian_search", { query: "DISTRIBUTED" })) as {
      path: string;
      snippet: string;
    }[];
    expect(hits.map((h) => h.path)).toEqual(["alpha.md"]);
    expect(hits[0]?.snippet).toContain("distributed systems");
  });

  it("matches the title too", async () => {
    const hits = (await tools.callJson("obsidian_search", { query: "beta note" })) as unknown[];
    expect(hits).toHaveLength(1);
  });

  it("returns nothing when there is no match", async () => {
    expect((await tools.callJson("obsidian_search", { query: "zzzz" })) as unknown[]).toEqual([]);
  });

  it("honours the limit across vaults", async () => {
    const hits = (await tools.callJson("obsidian_search", {
      query: "note",
      limit: 1,
    })) as unknown[];
    expect(hits).toHaveLength(1);
  });

  it("refuses an unknown vault, naming the configured vault ids and no path", async () => {
    const err = await tools.call("obsidian_search", { query: "note", vault: "/nowhere" }).then(
      () => undefined,
      (e: unknown) => e as Error,
    );
    expect(err?.message).toContain("Unknown vault");
    expect(err?.message).toMatch(/Configured vault ids: [0-9a-f]{12} \(/u);
    expect(err?.message).not.toContain(roots[0] ?? "<unset>");
  });

  it("searches the named vault, and all of them when none is named", async () => {
    const id = ((await tools.callJson("obsidian_list", {})) as { vault_id: string }[])[0]?.vault_id;
    const named = (await tools.callJson("obsidian_search", {
      query: "note",
      vault: id,
    })) as unknown[];
    const all = (await tools.callJson("obsidian_search", { query: "note" })) as unknown[];
    expect(named.length).toBeGreaterThan(0);
    expect(named).toHaveLength(all.length);
  });
});

describe("obsidian_get when the file system refuses", () => {
  const denied = (path: string): Error =>
    Object.assign(new Error(`EACCES: permission denied, ${path}`), { code: "EACCES" });

  /** The failure of `obsidian_get` for `path` in the configured vault. */
  async function failureFor(path: string): Promise<string> {
    return tools.call("obsidian_get", { vault: roots[0], path }).then(
      () => "the read resolved",
      (err: unknown) => (err as Error).message,
    );
  }

  it("says a folder named like a note is not found, without the vault's path", async () => {
    mkdirSync(join(roots[0] ?? "", "folder.md"));
    expect(await failureFor("folder.md")).toBe("Note not found: folder.md");
  });

  it("does not call a note it may not read missing", async () => {
    const original = fs.readFileSync;
    const spy = spyOn(fs, "readFileSync").mockImplementation(((path: string, options: "utf8") => {
      if (path.endsWith("alpha.md")) throw denied(path);
      return original(path, options);
    }) as typeof fs.readFileSync);
    try {
      expect(await failureFor("alpha.md")).toStartWith("EACCES: permission denied");
    } finally {
      spy.mockRestore();
    }
  });

  it("does not call a note whose real path it may not resolve missing", async () => {
    const original = fs.realpathSync;
    // Both resolvers refuse the note, and only the note: the vault's own folder still resolves.
    const refusing = (resolver: (path: string) => string) => (path: string) => {
      if (path.endsWith("alpha.md")) throw denied(path);
      return resolver(path);
    };
    // lstat is refused too, as it is for an entry of a folder that may not be searched.
    const lstat = fs.lstatSync;
    const lstatSpy = spyOn(fs, "lstatSync").mockImplementation(((path: string) => {
      if (path.endsWith("alpha.md")) throw denied(path);
      return lstat(path);
    }) as typeof fs.lstatSync);
    const native = original.native;
    const realpathSpy = spyOn(fs, "realpathSync").mockImplementation(
      refusing(original) as unknown as typeof fs.realpathSync,
    );
    // The spy stands in for the function only, so the native resolver is given to it here.
    fs.realpathSync.native = refusing(native) as unknown as typeof native;
    try {
      expect(await failureFor("alpha.md")).toStartWith("EACCES: permission denied");
    } finally {
      realpathSpy.mockRestore();
      lstatSpy.mockRestore();
    }
  });
});
