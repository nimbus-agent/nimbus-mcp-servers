/** Taking and releasing the lock a log is appended under. */

import { randomBytes } from "node:crypto";
import { hostname } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { errorCode } from "./fs-errors.ts";
import {
  backoffMs,
  inspectLock,
  lockInTransition,
  removeLockIf,
  takeOver,
  tryCreateLock,
} from "./lock-file.ts";
import type { AuditLockOptions, LockFs } from "./lock-fs.ts";
import { type HeldLock, isAbandoned, localPidSpace, lockOwner } from "./lock-owner.ts";

export async function acquireLock(
  fs: LockFs,
  path: string,
  lockPath: string,
  opts: AuditLockOptions,
): Promise<string> {
  const token = JSON.stringify({
    pid: process.pid,
    host: hostname(),
    pidSpace: localPidSpace(),
    nonce: randomBytes(16).toString("hex"),
    since: new Date().toISOString(),
  });
  const deadline = Date.now() + opts.timeoutMs;
  let transient: unknown;
  for (let attempt = 0; ; attempt += 1) {
    const step = await tryLock(fs, lockPath, token, opts);
    if (step.taken) return token;
    transient = step.transient ?? transient;
    if (Date.now() >= deadline) {
      throw lockTimeout(path, lockPath, opts.timeoutMs, step.held, transient);
    }
    if (!step.freed) await sleep(backoffMs(attempt)); // NOSONAR S9382: the backoff between attempts at one lock, which must not overlap — a waiter backs off to let the holder finish, by a random amount so waiters do not retry in lockstep.
  }
}

/** One attempt at the lock: taken, or what stood in the way. */
type LockTry =
  | { readonly taken: true }
  | {
      readonly taken: false;
      /** The lock as it was found, when it could be read. */
      readonly held: HeldLock | undefined;
      /** Released already, or abandoned and now removed: worth trying again at once. */
      readonly freed: boolean;
      /** An error read as the lock changing hands, which is waited out rather than thrown. */
      readonly transient?: unknown;
    };

async function tryLock(
  fs: LockFs,
  lockPath: string,
  token: string,
  opts: AuditLockOptions,
): Promise<LockTry> {
  let held: HeldLock | undefined;
  try {
    if (await tryCreateLock(fs, lockPath, token)) return { taken: true };
    held = await inspectLock(fs, lockPath);
    // A takeover that fails — another writer's is under way, or a rename was refused while another
    // process had the file open — is not skipped but retried, after the wait, against a fresh look
    // at the lock.
    const freed =
      held === undefined ||
      (isAbandoned(held, opts.staleMs) && (await takeOver(fs, lockPath, opts).catch(() => false)));
    return { taken: false, held, freed };
  } catch (e) {
    if (!(await lockInTransition(fs, e, lockPath))) throw e;
    return { taken: false, held, freed: false, transient: e };
  }
}

function lockTimeout(
  path: string,
  lockPath: string,
  timeoutMs: number,
  held: HeldLock | undefined,
  transient: unknown,
): Error {
  const pid = held === undefined ? undefined : lockOwner(held.content)?.pid;
  const holder = pid === undefined ? "" : `, held by process ${pid}`;
  // Waited out as a lock changing hands, but it may be the real cause: name it.
  const lastError = transient === undefined ? "" : ` (last seen: ${errorCode(transient)})`;
  return new Error(
    `audit log ${path}: gave up after ${timeoutMs} ms waiting for its lock ${lockPath}${holder}` +
      `${lastError}; the entry was not written`,
  );
}

/**
 * Release a lock this append holds. False means it was no longer ours: another writer judged it
 * abandoned and took it over while the entry was being written.
 */
export async function releaseLock(fs: LockFs, lockPath: string, token: string): Promise<boolean> {
  try {
    return await removeLockIf(fs, lockPath, token);
  } catch (e) {
    // The entry is written and chained, so the append stands. The lock file stays behind and the
    // next writer takes it over once it is `staleMs` old. Say so on stderr: stdout is a stdio MCP
    // server's protocol channel.
    process.stderr.write(
      `nimbus-connector: could not remove the audit-log lock ${lockPath}: ` +
        `${e instanceof Error ? e.message : String(e)}\n`,
    );
    return true;
  }
}
