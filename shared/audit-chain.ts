import { appendFile, open, realpath, stat } from "node:fs/promises";
import { resolve } from "node:path";
import {
  type AuditEntry,
  type ChainedLine,
  GENESIS_HASH,
  hashEquals,
  linkHash,
} from "./audit-chain/entry.ts";
import { acquireLock, releaseLock } from "./audit-chain/lock.ts";
import { readSettled } from "./audit-chain/lock-file.ts";
import { type AuditLockOptions, DEFAULT_AUDIT_LOCK, NODE_FS } from "./audit-chain/lock-fs.ts";
import { parseLine, readLines, tailHash } from "./audit-chain/log-lines.ts";

export { type AuditEntry, type AuditOutcome, GENESIS_HASH } from "./audit-chain/entry.ts";
export type { AuditLockOptions, LockFs, LockHandle } from "./audit-chain/lock-fs.ts";

/** The appends queued in THIS process, per log; each starts when the one before it has settled. */
const appendQueues = new Map<string, Promise<void>>();

function inQueue(key: string, task: () => Promise<void>): Promise<void> {
  const run = (appendQueues.get(key) ?? Promise.resolve()).then(task);
  // A failed append must not stall the ones behind it, so the next waits on the settled result.
  const settled = run.catch(() => undefined);
  appendQueues.set(key, settled);
  // `settled` never rejects, and nothing waits on its cleanup.
  void settled.then(() => {
    if (appendQueues.get(key) === settled) appendQueues.delete(key);
  });
  return run;
}

/**
 * Append one entry, linked to the line that is actually last when it is written.
 *
 * The link is read from the log and the entry written after it, so two appends interleaved between
 * those steps both link to the same predecessor and the chain breaks at the second: the consent
 * kit's records from parallel tool calls did exactly that, and so did two connector processes
 * sharing one `NIMBUS_MCP_AUDIT_LOG`. Appends are therefore serialised twice over. Within a
 * process they queue per log, so entries land in the order they were recorded. Across processes
 * the read and the write happen under a lock file beside the log, `<log>.lock`, created with
 * `O_EXCL`; a lock whose holder has died is taken over, as `isAbandoned` and `takeOver` describe.
 *
 * Fails closed. An append that cannot take the lock within `timeoutMs`, cannot read the log, or
 * finds a last line it cannot link to writes nothing and rejects — and the consent kit does not
 * run a write whose entry did not land.
 *
 * The lock sits beside the file the path resolves to through any symlink, so every writer that
 * reaches the log through a symlink still takes the one lock. A hard link to the log, or a
 * container mount of the log file alone rather than its directory, still gets a lock of its own.
 */
export function appendAuditEntry(
  path: string,
  entry: AuditEntry,
  lock: AuditLockOptions = DEFAULT_AUDIT_LOCK,
): Promise<void> {
  const named = resolve(path);
  return inQueue(named, async () => appendUnderLock(await logFile(named), entry, lock));
}

/**
 * The file a log path names, every symlink resolved. The log is created first if it does not exist
 * yet: a symlink to a log nobody has written to resolves to nothing, and its first append would
 * lock beside the symlink while later ones lock beside the file.
 *
 * A path that names a folder is refused here, in words: left alone it fails at the open or at the
 * first read, by platform, as `EISDIR: illegal operation on a directory`.
 */
async function logFile(named: string): Promise<string> {
  // Open first and ask the open handle what it is: a check of the path before the open could be
  // overtaken by a change to the path between the two.
  const handle = await open(named, "a").catch(async (error: unknown) => {
    // Where a folder cannot be opened this way at all, say why; this look only words the error.
    const there = await stat(named).catch(() => undefined);
    throw there?.isDirectory() === true ? isAFolder(named) : error;
  });
  try {
    if ((await handle.stat()).isDirectory()) throw isAFolder(named);
  } finally {
    await handle.close();
  }
  return realpath(named);
}

function isAFolder(named: string): Error {
  return new Error(
    `audit log ${named}: this is a folder, and the log must be a file ` +
      "(NIMBUS_MCP_AUDIT_LOG names it), so the entry was not written",
  );
}

async function appendUnderLock(
  log: string,
  entry: AuditEntry,
  opts: AuditLockOptions,
): Promise<void> {
  const fs = opts.fs ?? NODE_FS;
  const lockPath = `${log}.lock`;
  const token = await acquireLock(fs, log, lockPath, opts);
  let outcome: "written" | "lost" | { readonly error: unknown };
  try {
    const lines = await readLines(log);
    const last = lines.at(-1);
    const prev = last === undefined ? GENESIS_HASH : tailHash(log, last, lines.length);
    const line: ChainedLine = { seq: lines.length + 1, prev, hash: linkHash(prev, entry), entry };
    // A lock taken over while the log was being read may be guarding another writer's append right
    // now. Checked as late as it can be, so the only window left open is between this check and
    // the write.
    const holder = await readSettled(fs, lockPath);
    if (holder === undefined) {
      throw new Error(
        `audit log ${log}: could not read its lock ${lockPath} back before writing, ` +
          "so the entry was not written",
      );
    }
    if (holder === token) {
      await appendFile(log, `${JSON.stringify(line)}\n`, "utf8");
      outcome = "written";
    } else {
      outcome = "lost";
    }
  } catch (error) {
    outcome = { error };
  }
  // A lock that is someone else's now is theirs to release; even renaming it aside and back would
  // leave its name free for a moment, for a third writer to take.
  if (outcome === "lost") {
    throw new Error(
      `audit log ${log}: another writer took over this append's lock as abandoned; ` +
        "the entry was not written",
    );
  }
  const stillOurs = await releaseLock(fs, lockPath, token);
  if (outcome !== "written") throw outcome.error;
  if (!stillOurs) {
    throw new Error(
      `audit log ${log}: the entry was written, but another writer took over its lock while it ` +
        "was being written, so the chain may not verify past it",
    );
  }
}

/**
 * Walk the chain.
 *
 * Returns the 1-based line where the links first stop agreeing, which covers both a tampered entry
 * and a deleted one — a deletion breaks the successor's `prev` link.
 *
 * A log that does not exist is an empty chain; one that exists but cannot be read rejects, rather
 * than verifying as empty. The log is read without taking its lock, so a line that is still being
 * written when it is read reports as a break: verify a log no connector is writing to.
 */
export async function verifyAuditChain(
  path: string,
): Promise<{ ok: true; count: number } | { ok: false; brokenAtLine: number }> {
  const lines = await readLines(path);
  let prev = GENESIS_HASH;
  for (const [i, raw] of lines.entries()) {
    // A line that is not JSON, or JSON without both links (`null`, `{}`), breaks the chain at its
    // own line too. It used to reject instead, since a missing link is not a string to compare.
    const line = parseLine(raw);
    const linked = line?.prev;
    const hash = line?.hash;
    if (
      typeof linked !== "string" ||
      typeof hash !== "string" ||
      !hashEquals(linked, prev) ||
      !hashEquals(hash, linkHash(prev, line?.entry))
    ) {
      return { ok: false, brokenAtLine: i + 1 };
    }
    prev = hash;
  }
  return { ok: true, count: lines.length };
}
