/** Reading the log back, line by line. */

import { readFile } from "node:fs/promises";
import type { ChainedLine } from "./entry.ts";
import { errorCode } from "./fs-errors.ts";

export async function readLines(path: string): Promise<string[]> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (e) {
    // Only a log that does not exist yet is empty. Any other failure to read it — a permission, a
    // directory at the path, a Windows sharing violation — says nothing about its contents, and
    // reading it as empty chained the next entry to the genesis hash in the middle of a log that
    // already had entries, and made verification pass on a log nobody could read.
    if (errorCode(e) === "ENOENT") return [];
    throw e;
  }
  const trimmed = text.trimEnd();
  return trimmed === "" ? [] : trimmed.split("\n");
}

/** The hash a new entry links to: the one the log's last line carries. */
export function tailHash(path: string, last: string, lineNo: number): string {
  const hash = parseLine(last)?.hash;
  if (typeof hash === "string") return hash;
  // A torn last line, from a writer that died mid-write or a hand edit. Linking past it would hide
  // whatever it was; refuse, so the write it records does not run unrecorded.
  throw new Error(
    `audit log ${path}: line ${lineNo} is not a chained entry, so no entry can be linked after it`,
  );
}

/** A log line as read back: a `ChainedLine`'s fields, none of them checked yet. */
type UncheckedLine = { readonly [K in keyof ChainedLine]?: unknown };

/** A log line's fields, or `undefined` for a line that is not a JSON object. */
export function parseLine(raw: string): UncheckedLine | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  return typeof parsed === "object" && parsed !== null ? (parsed as UncheckedLine) : undefined;
}
