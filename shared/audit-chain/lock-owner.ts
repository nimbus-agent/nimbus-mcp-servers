/** Who holds a lock, and whether that holder is gone. */

import { readFileSync, readlinkSync } from "node:fs";
import { hostname } from "node:os";
import { errorCode } from "./fs-errors.ts";

type LockOwner = {
  readonly pid: number;
  readonly host: string;
  readonly pidSpace: string | undefined;
};

export function lockOwner(content: string): LockOwner | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const { pid, host, pidSpace } = parsed as Record<string, unknown>;
  if (typeof pid !== "number" || typeof host !== "string") return undefined;
  return { pid, host, pidSpace: typeof pidSpace === "string" ? pidSpace : undefined };
}

/**
 * The processes a pid probe from this process can see, named so that two processes share the name
 * only when they see the same ones. On Linux that is the running kernel, by its boot id, and this
 * process's PID namespace: containers, Flatpak sandboxes and WSL each run in a namespace of their
 * own, often under the hostname of the machine they run on, and a pid from another namespace means
 * nothing here. On Windows and macOS it is the platform: WSL runs under its Windows host's
 * hostname, and the platform keeps its Linux pids apart from Windows ones.
 *
 * `undefined` where it cannot be read, and then no lock is judged by its pid at all.
 */
function readPidSpace(): string | undefined {
  if (process.platform === "win32" || process.platform === "darwin") return process.platform;
  if (process.platform !== "linux") return undefined;
  try {
    const boot = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
    return `linux ${boot} ${readlinkSync("/proc/self/ns/pid")}`;
  } catch {
    return undefined;
  }
}

/** Read once: a process stays in the PID namespace, and on the kernel, it started in. */
let ownPidSpace: { readonly value: string | undefined } | undefined;

export function localPidSpace(): string | undefined {
  ownPidSpace ??= { value: readPidSpace() };
  return ownPidSpace.value;
}

/**
 * Whether a process in this one's pid space has provably exited. Signal 0 tests for a process
 * without delivering anything, and only ESRCH proves it gone: EPERM is a live process this one may
 * not signal. A pid that is not a positive integer is never signalled, since 0 and negative pids
 * address process groups.
 */
function hasExited(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (e) {
    return errorCode(e) === "ESRCH";
  }
}

export type HeldLock = { readonly content: string; readonly ageMs: number };

/**
 * A lock may be taken over when its holder is provably gone — a process this one can see, that has
 * exited — or when it is older than any live append. The second covers what the first cannot
 * judge: a holder on another host or in another PID namespace, a pid that has since been reused,
 * and a lock whose body was never written because its holder died between creating and writing it.
 *
 * The pid is probed only for a lock written on this host and in this pid space (`readPidSpace`).
 * A holder the probe cannot see reads as exited while it runs: WSL beside Windows, both under one
 * hostname, took over each other's live locks at once and broke the chain. On Windows and macOS
 * the hostname is all that tells two machines apart, so two machines sharing a log must not share
 * a hostname.
 */
export function isAbandoned(lock: HeldLock, staleMs: number): boolean {
  if (lock.ageMs > staleMs) return true;
  const owner = lockOwner(lock.content);
  const here = localPidSpace();
  return (
    owner !== undefined &&
    here !== undefined &&
    owner.pidSpace === here &&
    owner.host === hostname() &&
    hasExited(owner.pid)
  );
}
