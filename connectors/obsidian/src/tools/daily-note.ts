/** Daily note tools: appending to today's note and reading it. */

import { closeSync, fstatSync, mkdirSync, openSync, readSync, statSync, writeSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import {
  DAILY_NOTE_TAIL_BYTES,
  readUtf8Tail,
  resolveDailyNoteRelativePath,
} from "./daily-note-files.ts";
import type { ObsidianRegistrars } from "./registrars.ts";
import {
  assertRealpathWithinVault,
  assertWithinVault,
  pathEntryExists,
  syncToolHandler,
} from "./vault-paths.ts";
import { requireVault, type VaultEntry } from "./vaults.ts";

/**
 * A `YYYY-MM-DD` that is a day on the calendar. `new Date("2020-02-30T00:00:00Z")` is 1 March, so
 * without this a write asked for 30 February lands in another day's note.
 */
function isCalendarDate(dateIso: string): boolean {
  const date = new Date(`${dateIso}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === dateIso;
}

const dateIsoSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(isCalendarDate, { message: "date_iso is not a day on the calendar" })
  .optional();

export function registerDailyNoteTools(kit: ObsidianRegistrars): void {
  const { VAULTS, reg, registerWriteTool } = kit;

  /**
   * The vault and the daily note a daily-note tool names: ONE resolution, shared by the append and
   * the read, so the read shows exactly the note the append would write. String containment
   * (`assertWithinVault`) and then realpath containment (`assertRealpathWithinVault`).
   */
  function resolveDailyNote(parsed: { vault_id: string; date_iso?: string | undefined }): {
    v: VaultEntry;
    rel: string;
    abs: string;
  } {
    const v = requireVault(VAULTS, parsed.vault_id, "Unknown vault_id");
    const date =
      parsed.date_iso === undefined ? new Date() : new Date(`${parsed.date_iso}T00:00:00Z`);
    const rel = resolveDailyNoteRelativePath(v.root, date);
    const abs = assertWithinVault(v.root, rel);
    assertRealpathWithinVault(v.root, abs, rel);
    return { v, rel, abs };
  }

  const appendDailyNoteSchema = z.object({
    vault_id: z.string().min(1),
    content: z.string().min(1),
    date_iso: dateIsoSchema,
  });

  registerWriteTool(
    "obsidian_append_to_daily_note",
    {
      mutates: "obsidian.note.append",
      // Append-only by construction — it never overwrites — so the note is recoverable by editing.
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "vault", value: p.vault_id }),
    },
    "Append text to today's Obsidian daily note. Creates the file if it does not exist. Always appends — never overwrites. Adds a leading newline when the existing file does not end in one. Requires HITL `obsidian.note.append`.",
    appendDailyNoteSchema,
    syncToolHandler((parsed) => {
      const { v, rel, abs } = resolveDailyNote(parsed);
      mkdirSync(dirname(abs), { recursive: true });
      // Again, now the folders exist: what was created must still be inside the vault.
      assertRealpathWithinVault(v.root, abs, rel);

      const fd = openSync(abs, "a+");
      let bytes = 0;
      try {
        let prefix = "";
        const size = fstatSync(fd).size;
        if (size > 0) {
          const tail = Buffer.alloc(1);
          readSync(fd, tail, 0, 1, size - 1);
          if (tail[0] !== 0x0a) {
            prefix = "\n";
          }
        }
        const final = `${prefix}${parsed.content}`;
        const buf = Buffer.from(final, "utf8");
        writeSync(fd, buf);
        bytes = buf.length;
      } finally {
        try {
          closeSync(fd);
        } catch {
          // ignore close errors
        }
      }

      return jsonResult({
        appended: true,
        vault_id: v.id,
        vault_name: v.name,
        path: rel,
        bytes,
      });
    }),
  );

  const dailyNoteGetSchema = z.object({
    vault_id: z.string().min(1),
    date_iso: dateIsoSchema,
  });

  reg(
    "obsidian_daily_note_get",
    `Read the end of the Obsidian daily note that obsidian_append_to_daily_note would write for the same vault_id and date_iso (today in UTC when omitted). Returns { vault_id, vault_name, path, exists, size_bytes, tail }: tail is at most the last ${String(DAILY_NOTE_TAIL_BYTES)} bytes, starting on a character boundary; a missing note is exists: false, size_bytes: 0, tail "". Read-only.`,
    dailyNoteGetSchema,
    syncToolHandler((parsed) => {
      const { v, rel, abs } = resolveDailyNote(parsed);
      let exists = false;
      let size = 0;
      let tail = "";
      if (pathEntryExists(abs)) {
        if (!statSync(abs).isFile()) {
          throw new Error(`Daily note is not a file: ${rel}`);
        }
        exists = true;
        ({ size, tail } = readUtf8Tail(abs, DAILY_NOTE_TAIL_BYTES));
      }
      return jsonResult({
        vault_id: v.id,
        vault_name: v.name,
        path: rel,
        exists,
        size_bytes: size,
        tail,
      });
    }),
  );
}
