/** The CLI stub, scratch-directory probes and fixed window the aws cost tool tests share. */

import { expect } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";

/** The scratch directories the cost tools leave in the temp dir: there must be none. */
export function scratchDirs(): string[] {
  return readdirSync(tmpdir()).filter((n) => n.startsWith("nimbus-aws-cost-"));
}

/** The file a `file://` argument names, read while the CLI would be reading it. */
export function fileArg(command: readonly string[], flag: string): unknown {
  const at = command.indexOf(flag);
  const url = command[at + 1] ?? "";
  expect(url.startsWith("file://")).toBe(true);
  return JSON.parse(readFileSync(url.slice("file://".length), "utf8")) as unknown;
}

export const DAY_MS = 86_400_000;
export const SINCE = Date.UTC(2026, 11, 1);
export const UNTIL = Date.UTC(2026, 11, 3);
