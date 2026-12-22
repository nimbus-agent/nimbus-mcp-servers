/** The settings and file operations a log's lock is made of. */

import { type FileHandle, link, open, readFile, rename, stat, unlink } from "node:fs/promises";

/**
 * How long one writer may hold a log's lock, and how long another waits for it.
 *
 * An append holds the lock for one read of the log and one write: 85 ms for a 155 MB log, measured.
 */
export type AuditLockOptions = {
  /**
   * Once a lock file is older than this, its holder is taken to be gone and the lock is taken over,
   * which is what lets the log recover from a writer killed mid-append. Ten seconds is two orders
   * of magnitude above any append a live writer makes.
   */
  readonly staleMs: number;
  /**
   * How long an append waits for the lock before it fails. Longer than `staleMs`, so a waiter
   * always outlasts a left-behind lock it could not prove abandoned straight away.
   */
  readonly timeoutMs: number;
  /**
   * The file operations the lock is made of, `node:fs/promises` unless given. Only tests pass
   * this, to reproduce failures that only some filesystems produce: WSL's `/mnt` drives among them.
   */
  readonly fs?: LockFs;
};

/** One open lock file. */
export type LockHandle = Pick<FileHandle, "readFile" | "stat" | "writeFile" | "close">;

/** The file operations the lock is made of. The log itself is read and written directly. */
export type LockFs = {
  readonly open: (path: string, flags: "r" | "wx") => Promise<LockHandle>;
  readonly readFile: (path: string, encoding: "utf8") => Promise<string>;
  readonly rename: (from: string, to: string) => Promise<void>;
  readonly link: (existing: string, created: string) => Promise<void>;
  readonly unlink: (path: string) => Promise<void>;
  readonly stat: (path: string) => Promise<{ isDirectory(): boolean }>;
};

export const NODE_FS: LockFs = { open, readFile, rename, link, unlink, stat };

export const DEFAULT_AUDIT_LOCK: AuditLockOptions = { staleMs: 10_000, timeoutMs: 30_000 };
