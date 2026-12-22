/** One lock file: creating, reading, removing and taking over. */

import { randomBytes, randomInt } from "node:crypto";
import { dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { errorCode, isGone } from "./fs-errors.ts";
import type { AuditLockOptions, LockFs, LockHandle } from "./lock-fs.ts";
import { type HeldLock, isAbandoned } from "./lock-owner.ts";

/**
 * How many times `readSettled` reads before it gives up, with `backoffMs` between: under a tenth of
 * a second in all.
 */
const SETTLE_ATTEMPTS = 6;

/** Read a held lock through ONE handle, so its content and its age describe the same file. */
export async function inspectLock(fs: LockFs, lockPath: string): Promise<HeldLock | undefined> {
  let handle: LockHandle;
  try {
    handle = await fs.open(lockPath, "r");
  } catch (e) {
    // Released between the failed create and this read.
    if (errorCode(e) === "ENOENT") return undefined;
    throw e;
  }
  try {
    const content = await handle.readFile("utf8");
    const { mtimeMs } = await handle.stat();
    return { content, ageMs: Date.now() - mtimeMs };
  } finally {
    await handle.close();
  }
}

/**
 * Read a lock, trying again for a moment while the read fails or comes back empty. Resolves to the
 * last content read, which can be empty, or to `undefined` when no read succeeded.
 *
 * A lock is empty only from its creation until its token is written, or for good when its holder
 * died between the two, so an empty read is not yet an answer about whose it is. A failed read is
 * often not one either: WSL's `/mnt` drives report a lock that was renamed a moment ago as missing,
 * even to the process that renamed it. Measured there: 345 of 730 reads straight after a rename
 * failed while two other processes were reading the lock, and a single retry a millisecond later
 * read every one of them.
 */
export async function readSettled(fs: LockFs, path: string): Promise<string | undefined> {
  let lastRead: string | undefined;
  for (let attempt = 0; attempt < SETTLE_ATTEMPTS; attempt += 1) {
    if (attempt > 0) await sleep(backoffMs(attempt - 1)); // NOSONAR S9382: retries of one read, which must not overlap — the next read is worth making only once the lock has had time to settle.
    try {
      const content = await fs.readFile(path, "utf8");
      if (content !== "") return content;
      lastRead = content;
    } catch {
      // Missing for a moment, or not readable at all: tried again until the attempts run out.
    }
  }
  return lastRead;
}

/**
 * Remove the lock file only if it is the one whose content is `expected`; resolves to whether it
 * was. Reading it and then unlinking it would remove a lock another writer took between the two
 * calls, so the file is renamed aside first — one atomic step that claims exactly one file — and a
 * file that turns out to be someone else's lock is linked back. So is one that cannot be read back,
 * whose owner is then unknown, and this rejects.
 */
export async function removeLockIf(
  fs: LockFs,
  lockPath: string,
  expected: string,
): Promise<boolean> {
  const aside = `${lockPath}.${randomBytes(6).toString("hex")}`;
  try {
    await fs.rename(lockPath, aside);
  } catch (e) {
    if (errorCode(e) === "ENOENT") return false;
    throw e;
  }
  // Never judged from a failed read: on WSL's `/mnt` drives that made a writer give back its own
  // lock, then report it taken over.
  const moved = await readSettled(fs, aside);
  if (moved !== expected) {
    // Not the lock meant: give it back. If a third writer has taken the free name in the meantime
    // this fails, and the displaced holder finds its lock gone at its own check before it appends,
    // or when it releases, and its append refuses.
    await fs.link(aside, lockPath).catch(() => undefined);
  }
  // Only a name nothing reads remains if this fails.
  await fs.unlink(aside).catch(() => undefined);
  if (moved === undefined) {
    throw new Error(`could not read ${lockPath} back after moving it aside, so it was put back`);
  }
  return moved === expected;
}

/** Create the lock, holding `token`. False when another writer holds it. */
export async function tryCreateLock(fs: LockFs, lockPath: string, token: string): Promise<boolean> {
  let handle: LockHandle;
  try {
    // `wx` is O_CREAT | O_EXCL (CREATE_NEW on Windows): of all the writers racing here, exactly one
    // creates the file, on all three platforms.
    handle = await fs.open(lockPath, "wx");
  } catch (e) {
    if (errorCode(e) === "EEXIST") return false;
    throw e;
  }
  let written = false;
  try {
    await handle.writeFile(token, "utf8");
    written = true;
  } finally {
    await handle.close();
    // A lock holding no token can only be judged by its age; do not leave one behind.
    if (!written) await fs.unlink(lockPath).catch(() => undefined);
  }
  return true;
}

/**
 * Remove an abandoned lock — one writer at a time.
 *
 * Writers waiting on one lock find it abandoned together, each judging it from what it read before
 * the others acted. Removing it on that judgement let a slower writer move aside the fresh lock a
 * faster one had just taken in its place; it was handed back, but the faster writer's check before
 * it appends had already found its lock gone, and it refused its own entry. So a takeover first
 * takes a second lock, `<log>.lock.takeover`, and judges the lock again only while holding it: the
 * slower writer then finds the faster one's fresh lock, or none, and removes nothing.
 *
 * Resolves to whether the lock is gone. A takeover holds its lock for a moment, so one older than
 * `staleMs` was left by a writer that died during it, and is removed for the next attempt.
 */
export async function takeOver(
  fs: LockFs,
  lockPath: string,
  opts: AuditLockOptions,
): Promise<boolean> {
  const takeoverPath = `${lockPath}.takeover`;
  const token = randomBytes(16).toString("hex");
  if (!(await tryCreateLock(fs, takeoverPath, token))) {
    const stuck = await inspectLock(fs, takeoverPath);
    if (stuck !== undefined && stuck.ageMs > opts.staleMs) {
      await removeLockIf(fs, takeoverPath, stuck.content);
    }
    return false;
  }
  try {
    const held = await inspectLock(fs, lockPath);
    if (held === undefined) return true;
    return isAbandoned(held, opts.staleMs) && (await removeLockIf(fs, lockPath, held.content));
  } finally {
    await removeLockIf(fs, takeoverPath, token);
  }
}

/**
 * Whether an error creating or reading the lock means it is changing hands, rather than that it
 * cannot be had.
 *
 * Windows answers an open of a file that is being deleted with EPERM, not ENOENT, for the moment
 * until the deleting handle closes. Measured: a lock path that another process created and unlinked
 * in a loop made 221 to 720 of about 30,000 concurrent opens fail with EPERM within three seconds.
 * This module never unlinks the lock path itself — a release renames it aside, and the same churn
 * done by rename produced none — but an operator clearing a stuck lock by hand can, and EBUSY is
 * another process holding the file open without sharing. Elsewhere both are a real permission
 * problem, and fail at once.
 *
 * A lock that has gone since it was opened, or that is renamed while it is being created, is
 * changing hands too. Most filesystems go on serving a file renamed while it is open, but WSL's
 * `/mnt` drives answer ENOENT, and NFS can answer ESTALE. Measured on WSL, with other processes
 * taking and releasing the lock in a loop: a fifth to a half of the reads of an opened lock failed
 * that way, and 5 to 17 percent of the creates racing a Windows process. A lock whose directory is
 * missing gives ENOENT too, and that one fails at once.
 */
export async function lockInTransition(fs: LockFs, e: unknown, lockPath: string): Promise<boolean> {
  if (isGone(e)) {
    return fs.stat(dirname(lockPath)).then(
      (s) => s.isDirectory(),
      () => false,
    );
  }
  const code = errorCode(e);
  return process.platform === "win32" && (code === "EPERM" || code === "EBUSY");
}

/** 2, 4, 8 … 64 ms, plus up to half again at random, so waiters do not retry in lockstep. */
export function backoffMs(attempt: number): number {
  const base = Math.min(2 ** (attempt + 1), 64);
  return base + randomInt(0, base / 2 + 1);
}
