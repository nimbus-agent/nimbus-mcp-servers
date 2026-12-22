/** Where a daily note lives, what it is called and reading its end. */

import { closeSync, fstatSync, openSync, readFileSync, readSync } from "node:fs";
import { join } from "node:path";
import { stripTrailingSlashes } from "./vault-paths.ts";

/** How much of the end of a daily note `obsidian_daily_note_get` returns. */
export const DAILY_NOTE_TAIL_BYTES = 16 * 1024;

/** The positioned-read signature of `readSync`, injectable so a test can count what is read. */
export type PositionedRead = (
  fd: number,
  buffer: Buffer,
  offset: number,
  length: number,
  position: number,
) => number;

/**
 * The size of the file at `abs` and its last `maxBytes` bytes, decoded as UTF-8.
 *
 * Positioned reads of at most `maxBytes` in all, never the whole file. When the window starts
 * inside the file, the UTF-8 continuation bytes it begins with (the rest of a character the window
 * cut) are dropped, so the tail starts on a character boundary.
 */
export function readUtf8Tail(
  abs: string,
  maxBytes: number,
  read: PositionedRead = readSync,
): { size: number; tail: string } {
  const fd = openSync(abs, "r");
  try {
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - maxBytes);
    const length = size - start;
    const buf = Buffer.alloc(length);
    let got = 0;
    while (got < length) {
      const n = read(fd, buf, got, length - got, start + got);
      if (n <= 0) break;
      got += n;
    }
    let skip = 0;
    if (start > 0) {
      while (skip < 3 && skip < got && ((buf[skip] ?? 0) & 0xc0) === 0x80) skip++;
    }
    return { size, tail: buf.subarray(skip, got).toString("utf8") };
  } finally {
    closeSync(fd);
  }
}

/** The date tokens an Obsidian daily-note filename format may contain. */
const SUPPORTED_TOKENS = ["YYYY", "YY", "MM", "DD", "HH", "mm"] as const;

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/**
 * Expand an Obsidian daily-note filename format against a date, in UTC.
 *
 * Module scope, not nested in the registrar: it closes over nothing, and a
 * helper reachable only from inside a registration is a helper no test can
 * reach either.
 */
export function formatDailyNoteFilename(format: string, date: Date): string {
  const r: Record<string, string> = {
    YYYY: String(date.getUTCFullYear()),
    YY: String(date.getUTCFullYear() % 100).padStart(2, "0"),
    MM: pad2(date.getUTCMonth() + 1),
    DD: pad2(date.getUTCDate()),
    HH: pad2(date.getUTCHours()),
    mm: pad2(date.getUTCMinutes()),
  };
  let out = format;
  for (const tok of SUPPORTED_TOKENS) out = out.replaceAll(tok, r[tok] ?? "");
  return out;
}

/**
 * The vault-relative path of the daily note for `date`, honouring the vault's
 * own `.obsidian/daily-notes.json` when it has one. An absent or malformed
 * config falls back to a bare `YYYY-MM-DD.md` at the vault root.
 */
export function resolveDailyNoteRelativePath(vaultRoot: string, date: Date): string {
  const cfgPath = join(vaultRoot, ".obsidian", "daily-notes.json");
  let folder = "";
  let format = "YYYY-MM-DD";
  try {
    const parsed = JSON.parse(readFileSync(cfgPath, "utf8")) as unknown;
    if (parsed !== null && typeof parsed === "object") {
      const obj = parsed as Record<string, unknown>;
      if (typeof obj["folder"] === "string") folder = obj["folder"];
      if (typeof obj["format"] === "string" && obj["format"] !== "") {
        format = obj["format"];
      }
    }
  } catch {
    // fall through to defaults
  }
  const filename = `${formatDailyNoteFilename(format, date)}.md`;
  return folder === "" ? filename : `${stripTrailingSlashes(folder)}/${filename}`;
}
