/**
 * Temp logs, planted locks and helper processes the audit chain's tests share. Under `scripts/`
 * because everything under `shared/` but a test file is published.
 */

import { expect } from "bun:test";
import {
  link,
  mkdtemp,
  open,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  unlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import {
  type AuditEntry,
  type AuditLockOptions,
  appendAuditEntry,
  type LockFs,
} from "../shared/audit-chain.ts";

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

/** The temp directories these helpers made, for the test file that used them to remove. */
export const tempDirs: string[] = [];

export async function removeTempDirs(): Promise<void> {
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
}

export async function tempLog(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "nimbus-audit-"));
  tempDirs.push(dir);
  return join(dir, "audit.jsonl");
}

let ownLockFields: Record<string, unknown> | undefined;

/**
 * The fields this process writes into a lock, read back from a real append's own lock at its check
 * before writing: a lock planted from them is one this process could have left, on this host and
 * in its pid space.
 */
export async function ownLock(): Promise<Record<string, unknown>> {
  if (ownLockFields !== undefined) return ownLockFields;
  let body: string | undefined;
  const fs: LockFs = {
    ...REAL_FS,
    readFile: async (path, encoding) => {
      const text = await readFile(path, encoding);
      if (path.endsWith(".lock")) body = text;
      return text;
    },
  };
  await appendAuditEntry(await tempLog(), entry("probe", "executed"), { ...DEFAULTS, fs });
  if (body === undefined) throw new Error("the append never read its own lock back");
  ownLockFields = JSON.parse(body) as Record<string, unknown>;
  return ownLockFields;
}

/** A lock body naming `pid`, and otherwise this process's own, with `fields` overriding either. */
export async function lockBody(pid: number, fields: Record<string, unknown> = {}): Promise<string> {
  return JSON.stringify({ ...(await ownLock()), pid, nonce: "planted", ...fields });
}

/**
 * Run `n` writer processes on one log, `count` entries each, as `w0`…`w<n-1>`, all queued behind a
 * lock this test holds: one naming this live process, and fresh, so it is waited for and never
 * taken over. Once every writer has begun its first append, `then` is handed the lock to release
 * or age; the writers are then awaited, and every one must exit cleanly. `launch(k)` is put in
 * front of writer `k`'s command. Resolves to the PID namespace each writer reported, on Linux.
 *
 * Holding the lock is what makes the writers overlap by construction: each began before `then`,
 * and none can finish an append until after it. Without it one writer could finish before the next
 * had started, and a test of the lock would pass with no lock at all.
 */
export async function writeConcurrently(
  log: string,
  n: number,
  count: number,
  then: (lockPath: string) => Promise<void>,
  launch: (k: number) => readonly string[] = () => [],
): Promise<string[]> {
  const lockPath = await plantLock(log, await lockBody(process.pid));
  const dir = await mkdtemp(join(tmpdir(), "nimbus-audit-writers-"));
  tempDirs.push(dir);
  const script = join(dir, "writer.ts");
  await writeFile(script, WRITER_SOURCE);
  const procs = Array.from({ length: n }, (_, k) =>
    Bun.spawn([...launch(k), process.execPath, script, log, `w${k}`, String(count), dir], {
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    }),
  );
  try {
    const deadline = Date.now() + 60_000;
    while ((await readdir(dir)).filter((f) => f.startsWith("started-")).length < n) {
      if (Date.now() > deadline) throw new Error("the writer processes never started");
      await Bun.sleep(5);
    }
    const namespaces = await Promise.all(
      Array.from({ length: n }, (_, k) => readFile(join(dir, `started-w${k}`), "utf8")),
    );
    await then(lockPath);
    const codes = await Promise.all(procs.map((p) => p.exited));
    const stderr = await Promise.all(procs.map((p) => new Response(p.stderr).text()));
    expect({ codes, stderr }).toEqual({
      codes: Array.from({ length: n }, () => 0),
      stderr: Array.from({ length: n }, () => ""),
    });
    return namespaces;
  } finally {
    for (const p of procs) p.kill();
  }
}
