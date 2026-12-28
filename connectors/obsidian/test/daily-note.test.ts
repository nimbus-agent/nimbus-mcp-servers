// Daily notes: file names, appending and reading.

import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  setSystemTime,
  spyOn,
} from "bun:test";
import * as fs from "node:fs";
import { existsSync, mkdirSync, readdirSync, readFileSync, readSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type CapturedTools,
  captureStandaloneTools,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import {
  DAILY_NOTE_TAIL_BYTES,
  formatDailyNoteFilename,
  type PositionedRead,
  readUtf8Tail,
  registerObsidianTools,
  resolveDailyNoteRelativePath,
} from "../src/tools.ts";
import {
  configureVaults,
  type DailyNoteReply,
  dailyVault,
  NOTE_A,
  NOTE_B,
  outsideDir,
  removeTempDirs,
  vault,
} from "./vault-fixtures.ts";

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

describe("obsidian_append_to_daily_note", () => {
  async function vaultId(): Promise<string> {
    const listed = (await tools.callJson("obsidian_list", {})) as { vault_id: string }[];
    return listed[0]?.vault_id ?? "";
  }

  it("creates the daily note when it does not exist", async () => {
    const id = await vaultId();
    await tools.call("obsidian_append_to_daily_note", {
      vault_id: id,
      content: "first line",
      date_iso: "2026-03-04",
    });
    expect(readFileSync(join(roots[0] ?? "", "2026-03-04.md"), "utf8")).toContain("first line");
  });

  it("appends rather than overwriting, separating with a newline", async () => {
    const id = await vaultId();
    for (const content of ["first", "second"]) {
      await tools.call("obsidian_append_to_daily_note", {
        vault_id: id,
        content,
        date_iso: "2026-03-05",
      });
    }
    const body = readFileSync(join(roots[0] ?? "", "2026-03-05.md"), "utf8");
    expect(body).toContain("first");
    expect(body).toContain("second");
    expect(body.indexOf("first")).toBeLessThan(body.indexOf("second"));
  });

  it("honours the vault's daily-notes folder and format", async () => {
    const root = vault({ "seed.md": "# Seed\n" });
    writeFileSync(
      join(root, ".obsidian", "daily-notes.json"),
      JSON.stringify({ folder: "Journal/", format: "YYYY-MM-DD-HHmm" }),
      "utf8",
    );
    const configured = configure(root);
    const listed = (await configured.callJson("obsidian_list", {})) as { vault_id: string }[];
    await configured.call("obsidian_append_to_daily_note", {
      vault_id: listed[0]?.vault_id ?? "",
      content: "entry",
      date_iso: "2026-03-06",
    });
    expect(readFileSync(join(root, "Journal", "2026-03-06-0000.md"), "utf8")).toContain("entry");
  });

  it("rejects an unknown vault id", async () => {
    await expect(
      tools.call("obsidian_append_to_daily_note", { vault_id: "nope", content: "x" }),
    ).rejects.toThrow("Unknown vault_id");
  });
});

describe("formatDailyNoteFilename", () => {
  const date = new Date("2026-03-04T05:06:07Z");

  it("expands every supported token, in UTC", () => {
    expect(formatDailyNoteFilename("YYYY-MM-DD", date)).toBe("2026-03-04");
    expect(formatDailyNoteFilename("YY/MM/DD HH:mm", date)).toBe("26/03/04 05:06");
  });

  it("zero-pads single-digit components", () => {
    expect(formatDailyNoteFilename("MM-DD", new Date("2026-01-02T00:00:00Z"))).toBe("01-02");
  });

  it("leaves unrecognised text alone", () => {
    expect(formatDailyNoteFilename("daily-YYYY", date)).toBe("daily-2026");
  });
});

describe("resolveDailyNoteRelativePath", () => {
  const date = new Date("2026-03-04T00:00:00Z");

  it("defaults to YYYY-MM-DD.md at the vault root", () => {
    expect(resolveDailyNoteRelativePath(vault({}), date)).toBe("2026-03-04.md");
  });

  it("reads folder and format from .obsidian/daily-notes.json", () => {
    const root = vault({});
    writeFileSync(
      join(root, ".obsidian", "daily-notes.json"),
      JSON.stringify({ folder: "Journal", format: "YYYY_MM_DD" }),
      "utf8",
    );
    expect(resolveDailyNoteRelativePath(root, date)).toBe("Journal/2026_03_04.md");
  });

  it("strips a trailing slash from the configured folder", () => {
    const root = vault({});
    writeFileSync(
      join(root, ".obsidian", "daily-notes.json"),
      JSON.stringify({ folder: "Journal///" }),
      "utf8",
    );
    expect(resolveDailyNoteRelativePath(root, date)).toBe("Journal/2026-03-04.md");
  });

  it("falls back to the defaults for a malformed or partial config", () => {
    const bad = vault({});
    writeFileSync(join(bad, ".obsidian", "daily-notes.json"), "{not json", "utf8");
    expect(resolveDailyNoteRelativePath(bad, date)).toBe("2026-03-04.md");

    const empty = vault({});
    writeFileSync(
      join(empty, ".obsidian", "daily-notes.json"),
      JSON.stringify({ format: "" }),
      "utf8",
    );
    expect(resolveDailyNoteRelativePath(empty, date)).toBe("2026-03-04.md");

    const notObject = vault({});
    writeFileSync(join(notObject, ".obsidian", "daily-notes.json"), "[1,2]", "utf8");
    expect(resolveDailyNoteRelativePath(notObject, date)).toBe("2026-03-04.md");
  });

  it("falls back to the defaults for a config that is JSON but no object at all", () => {
    for (const text of ['"Journal"', "null", "42"]) {
      const root = vault({});
      writeFileSync(join(root, ".obsidian", "daily-notes.json"), text, "utf8");
      expect({ text, path: resolveDailyNoteRelativePath(root, date) }).toEqual({
        text,
        path: "2026-03-04.md",
      });
    }
  });
});

describe("formatDailyNoteFilename, two-digit components", () => {
  it("keeps month, day, hour and minute of ten or more as they are", () => {
    expect(formatDailyNoteFilename("MM-DD HH:mm", new Date("2026-11-23T14:35:00Z"))).toBe(
      "11-23 14:35",
    );
  });
});

describe("obsidian_append_to_daily_note, more shapes", () => {
  async function onlyVaultId(configured: CapturedTools): Promise<string> {
    const listed = (await configured.callJson("obsidian_list", {})) as { vault_id: string }[];
    return listed[0]?.vault_id ?? "";
  }

  it("adds no blank line when the daily note already ends with a newline", async () => {
    const root = vault({ "seed.md": "# Seed\n", "2026-03-07.md": "line one\n" });
    const configured = configure(root);
    await configured.call("obsidian_append_to_daily_note", {
      vault_id: await onlyVaultId(configured),
      content: "line two",
      date_iso: "2026-03-07",
    });
    expect(readFileSync(join(root, "2026-03-07.md"), "utf8")).toBe("line one\nline two");
  });

  it("writes to today's note, in UTC, when no date is given", async () => {
    const root = vault({ "seed.md": "# Seed\n" });
    const configured = configure(root);
    const id = await onlyVaultId(configured);
    setSystemTime(new Date("2026-11-23T23:30:00Z"));
    try {
      await configured.call("obsidian_append_to_daily_note", { vault_id: id, content: "late" });
    } finally {
      setSystemTime();
    }
    expect(readFileSync(join(root, "2026-11-23.md"), "utf8")).toBe("late");
  });
});

describe("obsidian_daily_note_get", () => {
  it("is a READ: offered to a standalone client that cannot prompt, and runs with no prompt", async () => {
    resetConnectorModeForTests();
    setConnectorMode("standalone");
    const root = vault({ "2026-03-04.md": "standalone read" });
    process.env["OBSIDIAN_VAULT_PATHS_JSON"] = JSON.stringify([root]);
    const { tools: offered, prompts } = captureStandaloneTools(registerObsidianTools, {
      elicitation: false,
    });
    // The consent kit withholds every write from a client that cannot prompt; a read stays.
    expect(offered.names()).toContain("obsidian_daily_note_get");
    expect(offered.names()).not.toContain("obsidian_append_to_daily_note");
    const listed = (await offered.callJson("obsidian_list", {})) as { vault_id: string }[];
    const out = (await offered.callJson("obsidian_daily_note_get", {
      vault_id: listed[0]?.vault_id ?? "",
      date_iso: "2026-03-04",
    })) as DailyNoteReply;
    expect(out.tail).toBe("standalone read");
    expect(prompts).toEqual([]);
  });

  it("returns the whole of a small existing note, with its size", async () => {
    const { configured, id, root } = await dailyVault(undefined, {
      "2026-03-04.md": "line one\nline two\n",
    });
    const out = (await configured.callJson("obsidian_daily_note_get", {
      vault_id: id,
      date_iso: "2026-03-04",
    })) as DailyNoteReply;
    expect(out).toEqual({
      vault_id: id,
      vault_name: root.split(/[\\/]/).at(-1) ?? "",
      path: "2026-03-04.md",
      exists: true,
      size_bytes: 18,
      tail: "line one\nline two\n",
    });
  });

  it("reports a missing note as exists: false, size_bytes: 0 and an empty tail, creating nothing", async () => {
    const { configured, id, root } = await dailyVault({ folder: "Journal" });
    const out = (await configured.callJson("obsidian_daily_note_get", {
      vault_id: id,
      date_iso: "2026-03-05",
    })) as DailyNoteReply;
    expect(out).toMatchObject({
      path: "Journal/2026-03-05.md",
      exists: false,
      size_bytes: 0,
      tail: "",
    });
    expect(existsSync(join(root, "Journal"))).toBe(false);
  });

  it("names the note the vault's daily-notes folder and format name, as the append does", async () => {
    const { configured, id, root } = await dailyVault({
      folder: "Journal/",
      format: "YYYY-MM-DD-HHmm",
    });
    await configured.call("obsidian_append_to_daily_note", {
      vault_id: id,
      content: "appended entry",
      date_iso: "2026-03-06",
    });
    const out = (await configured.callJson("obsidian_daily_note_get", {
      vault_id: id,
      date_iso: "2026-03-06",
    })) as DailyNoteReply;
    expect(out).toMatchObject({
      path: "Journal/2026-03-06-0000.md",
      exists: true,
      tail: "appended entry",
    });
    expect(readFileSync(join(root, "Journal", "2026-03-06-0000.md"), "utf8")).toBe(
      "appended entry",
    );
  });

  it("reads today's note, in UTC, when no date is given", async () => {
    const { configured, id } = await dailyVault(undefined, { "2026-11-23.md": "today" });
    setSystemTime(new Date("2026-11-23T23:30:00Z"));
    try {
      const out = (await configured.callJson("obsidian_daily_note_get", {
        vault_id: id,
      })) as DailyNoteReply;
      expect(out).toMatchObject({ path: "2026-11-23.md", tail: "today" });
    } finally {
      setSystemTime();
    }
  });

  it("rejects an unknown vault id", async () => {
    await expect(
      tools.call("obsidian_daily_note_get", { vault_id: "nope", date_iso: "2026-03-04" }),
    ).rejects.toThrow("Unknown vault_id");
  });

  it("rejects a date that is not YYYY-MM-DD", async () => {
    await expect(
      tools.call("obsidian_daily_note_get", { vault_id: "x", date_iso: "2026-3-4" }),
    ).rejects.toThrow();
  });

  it("rejects a date that is not on the calendar, for the read and for the write", async () => {
    const { configured, id, root } = await dailyVault(undefined);
    for (const date_iso of ["2020-02-30", "2021-02-29", "2026-13-01", "2026-00-10", "2026-04-31"]) {
      // By its message: any other failure of the write (no consent, no write tool) would also
      // throw, and would also leave the folder empty.
      await expect(
        configured.call("obsidian_daily_note_get", { vault_id: id, date_iso }),
      ).rejects.toThrow("date_iso is not a day on the calendar");
      await expect(
        configured.call("obsidian_append_to_daily_note", { vault_id: id, content: "x", date_iso }),
      ).rejects.toThrow("date_iso is not a day on the calendar");
    }
    // Nothing was written under another day's name (30 February used to land in 1 March).
    expect(readdirSync(root).filter((name) => /^\d{4}-\d{2}-\d{2}\.md$/.test(name))).toEqual([]);
    // A leap day that exists is still a date.
    const leap = (await configured.callJson("obsidian_daily_note_get", {
      vault_id: id,
      date_iso: "2024-02-29",
    })) as DailyNoteReply;
    expect(leap).toMatchObject({ path: "2024-02-29.md" });
  });

  it("rejects a daily-note path that is a folder, not a file", async () => {
    const { configured, id, root } = await dailyVault(undefined);
    mkdirSync(join(root, "2026-03-08.md"));
    await expect(
      configured.call("obsidian_daily_note_get", { vault_id: id, date_iso: "2026-03-08" }),
    ).rejects.toThrow("Daily note is not a file: 2026-03-08.md");
  });

  it("returns only the last 16 KiB of a long note, starting on a character boundary", async () => {
    // 20 000 bytes of "a", then 3-byte characters: the 16 KiB window starts inside one of them.
    const body = `${"a".repeat(20_000)}${"€".repeat(6000)}END`;
    const { configured, id } = await dailyVault(undefined, { "2026-03-09.md": body });
    const out = (await configured.callJson("obsidian_daily_note_get", {
      vault_id: id,
      date_iso: "2026-03-09",
    })) as DailyNoteReply;
    expect(out.size_bytes).toBe(Buffer.byteLength(body, "utf8"));
    expect(out.tail.startsWith("€")).toBe(true);
    expect(out.tail.endsWith("€END")).toBe(true);
    expect(out.tail).not.toContain("�");
    const tailBytes = Buffer.byteLength(out.tail, "utf8");
    expect(tailBytes).toBeLessThanOrEqual(DAILY_NOTE_TAIL_BYTES);
    expect(tailBytes).toBeGreaterThan(DAILY_NOTE_TAIL_BYTES - 3);
    expect(body.endsWith(out.tail)).toBe(true);
  });
});

describe("readUtf8Tail", () => {
  it("reads at most the window from a 20 MB note, never the whole file", () => {
    const file = join(outsideDir(), "big.md");
    const size = 20 * 1024 * 1024;
    const buf = Buffer.alloc(size, 0x61);
    buf.write("THE END", size - 7, "utf8");
    writeFileSync(file, buf);

    const reads: { length: number; position: number }[] = [];
    const counting: PositionedRead = (fd, buffer, offset, length, position) => {
      reads.push({ length, position });
      return readSync(fd, buffer, offset, length, position);
    };
    const out = readUtf8Tail(file, DAILY_NOTE_TAIL_BYTES, counting);
    expect(out.size).toBe(size);
    expect(out.tail).toHaveLength(DAILY_NOTE_TAIL_BYTES);
    expect(out.tail.endsWith("THE END")).toBe(true);
    expect(reads.reduce((n, r) => n + r.length, 0)).toBe(DAILY_NOTE_TAIL_BYTES);
    expect(reads.every((r) => r.position >= size - DAILY_NOTE_TAIL_BYTES)).toBe(true);
  });

  it("returns a file shorter than the window whole, and an empty file as empty", () => {
    const dir = outsideDir();
    writeFileSync(join(dir, "short.md"), "short", "utf8");
    writeFileSync(join(dir, "empty.md"), "", "utf8");
    expect(readUtf8Tail(join(dir, "short.md"), 16)).toEqual({ size: 5, tail: "short" });
    expect(readUtf8Tail(join(dir, "empty.md"), 16)).toEqual({ size: 0, tail: "" });
  });

  it("drops only the continuation bytes of the one character the window cut", () => {
    const file = join(outsideDir(), "cut.md");
    // "€" is three bytes. A 4-byte window over "x€€" starts inside the first "€": keep the second.
    writeFileSync(file, "x€€", "utf8");
    expect(readUtf8Tail(file, 4)).toEqual({ size: 7, tail: "€" });
    // A window that starts exactly on a character keeps it.
    expect(readUtf8Tail(file, 6)).toEqual({ size: 7, tail: "€€" });
  });

  it("stops at a short read rather than looping", () => {
    const file = join(outsideDir(), "short-read.md");
    writeFileSync(file, "abcdef", "utf8");
    const out = readUtf8Tail(file, 16, () => 0);
    expect(out).toEqual({ size: 6, tail: "" });
  });
});

describe("a daily note that will not close cleanly", () => {
  it("is still reported as appended, since the text was written before the close", async () => {
    const root = vault({ "seed.md": "# Seed\n" });
    const configured = configureVaults(root);
    const listed = (await configured.callJson("obsidian_list", {})) as { vault_id: string }[];
    const close = fs.closeSync;
    const spy = spyOn(fs, "closeSync").mockImplementation((fd: number) => {
      close(fd);
      throw Object.assign(new Error("EIO: i/o error, close"), { code: "EIO" });
    });
    let reply: unknown;
    try {
      reply = await configured.callJson("obsidian_append_to_daily_note", {
        vault_id: listed[0]?.vault_id,
        content: "kept line",
        date_iso: "2026-03-09",
      });
    } finally {
      spy.mockRestore();
    }
    expect(reply).toEqual(expect.objectContaining({ appended: true, bytes: 9 }));
    expect(readFileSync(join(root, "2026-03-09.md"), "utf8")).toBe("kept line");
  });
});
