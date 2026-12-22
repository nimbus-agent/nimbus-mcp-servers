/**
 * Temp logs, planted locks and helper processes the audit chain's tests share. Under `scripts/`
 * because everything under `shared/` but a test file is published.
 */

import {
  link,
  open,
  readdir,
  readFile,
  rename,
  stat,
  unlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { basename, dirname } from "node:path";
import type { AuditEntry, AuditLockOptions, LockFs } from "../shared/audit-chain.ts";

/**
 * A writer PROCESS: it says it has started, and on Linux in which PID namespace, then appends
 * `count` entries to `log`, one after another, as connector `who`.
 *
 * Built by concatenation and run from a temp directory, so no writer script is kept in the tree.
 */
export const WRITER_SOURCE = [
  'import { readlinkSync, renameSync, writeFileSync } from "node:fs";',
  'import { join } from "node:path";',
  `import { appendAuditEntry } from ${JSON.stringify(new URL("../shared/audit-chain.ts", import.meta.url).href)};`,
  "const [log, who, count, dir] = process.argv.slice(2);",
  'const ns = process.platform === "linux" ? readlinkSync("/proc/self/ns/pid") : "";',
  // Renamed into place, so a `started-` file is never seen before its content is in it.
  'writeFileSync(join(dir, "starting-" + who), ns);',
  'renameSync(join(dir, "starting-" + who), join(dir, "started-" + who));',
  "for (let i = 0; i < Number(count); i += 1) {",
  "  await appendAuditEntry(log, {",
  '    ts: "2026-10-05T00:00:00.000Z", connector: who, tool: "t" + i, outcome: "executed", detail: {},',
  "  });",
  "}",
].join("\n");

/** Write a lock file as a writer would leave it behind, optionally backdated by `ageMs`. */
export async function plantLock(log: string, body: string, ageMs = 0): Promise<string> {
  const lockPath = `${log}.lock`;
  await writeFile(lockPath, body);
  if (ageMs > 0) {
    const then = new Date(Date.now() - ageMs);
    await utimes(lockPath, then, then);
  }
  return lockPath;
}

/** The module's own lock timings. */
export const DEFAULTS: AuditLockOptions = { staleMs: 10_000, timeoutMs: 30_000 };

/** The real file operations, for a test to wrap. */
export const REAL_FS: LockFs = { open, readFile, rename, link, unlink, stat };

/** The files beside a log other than the log itself: a lock left behind, or a renamed one. */
export async function leftovers(log: string): Promise<string[]> {
  return (await readdir(dirname(log))).filter((f) => f !== basename(log));
}

export const HOUR_MS = 3_600_000;

/** A lock that is never taken over by age, and a wait short enough to time out in a test. */
export const QUICK_TIMEOUT = { staleMs: HOUR_MS, timeoutMs: 250 };

export function entry(tool: string, outcome: AuditEntry["outcome"]): AuditEntry {
  return { ts: "2026-08-23T00:00:00.000Z", tool, outcome, connector: "github", detail: {} };
}

/** An error as a file operation raises it. */
export function fsError(code: string, path: string): Error {
  return Object.assign(new Error(`${code}: injected, '${path}'`), { code, path });
}

/** What `body` wrote to stderr. */
export async function capturingStderr(body: () => Promise<void>): Promise<string> {
  const writes: string[] = [];
  const original = process.stderr.write;
  process.stderr.write = ((chunk: string | Uint8Array) => {
    writes.push(typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk));
    return true;
  }) as typeof process.stderr.write;
  try {
    await body();
  } finally {
    process.stderr.write = original;
  }
  return writes.join("");
}
