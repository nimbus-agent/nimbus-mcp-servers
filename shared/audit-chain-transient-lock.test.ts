/** A lock the filesystem loses sight of for a moment. */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, open, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  capturingStderr,
  DEFAULTS,
  entry,
  fsError,
  HOUR_MS,
  leftovers,
  plantLock,
  QUICK_TIMEOUT,
  REAL_FS,
} from "../scripts/audit-chain-fixtures.ts";
import { appendAuditEntry, type LockFs, verifyAuditChain } from "./audit-chain.ts";

const tempDirs: string[] = [];

async function tempLog(): Promise<string> {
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
async function ownLock(): Promise<Record<string, unknown>> {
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
async function lockBody(pid: number, fields: Record<string, unknown> = {}): Promise<string> {
  return JSON.stringify({ ...(await ownLock()), pid, nonce: "planted", ...fields });
}

/** A lock that a release or a takeover has renamed aside: `<log>.lock.` and 12 hex digits. */
const ASIDE = /\.lock\.[0-9a-f]{12}$/;

/** Says yes the first `n` times it is asked; `fired` counts those. */
function firstTimes(n: number): { readonly next: () => boolean; readonly fired: () => number } {
  let fired = 0;
  return {
    next: () => {
      if (fired >= n) return false;
      fired += 1;
      return true;
    },
    fired: () => fired,
  };
}

afterAll(async () => {
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("a lock the filesystem loses sight of for a moment", () => {
  // WSL's /mnt drives report a lock that another process is renaming, or that was renamed a moment
  // ago, as missing — even to the process that renamed it — and NFS answers ESTALE for a file
  // removed while it was open. Each case puts one such answer into the lock's file operations.

  test("is still known for this append's own when it reads back as missing after release", async () => {
    // The release moves the lock aside before checking whose it is. Read once, a missing lock was
    // taken for another writer's, given back, and the written entry reported as taken over.
    const p = await tempLog();
    const fault = firstTimes(1);
    const fs: LockFs = {
      ...REAL_FS,
      readFile: (path, encoding) =>
        ASIDE.test(path) && fault.next()
          ? Promise.reject(fsError("ENOENT", path))
          : readFile(path, encoding),
    };
    await appendAuditEntry(p, entry("a", "executed"), { ...DEFAULTS, fs });
    expect(fault.fired()).toBe(1);
    expect(await verifyAuditChain(p)).toEqual({ ok: true, count: 1 });
    expect(await leftovers(p)).toEqual([]);
  });

  test("is not taken for another writer's on an empty read, which is tried again", async () => {
    // A lock is empty only from its creation until its token is written, so an empty read is not
    // yet an answer about whose it is.
    const p = await tempLog();
    const fault = firstTimes(1);
    const fs: LockFs = {
      ...REAL_FS,
      readFile: (path, encoding) =>
        ASIDE.test(path) && fault.next() ? Promise.resolve("") : readFile(path, encoding),
    };
    await appendAuditEntry(p, entry("a", "executed"), { ...DEFAULTS, fs });
    expect(fault.fired()).toBe(1);
    expect(await verifyAuditChain(p)).toEqual({ ok: true, count: 1 });
    expect(await leftovers(p)).toEqual([]);
  });

  test("that cannot be read back after release at all is put back, and the entry stands", async () => {
    // Whose lock was moved aside is then unknown, so it is not removed. Left in place, it is taken
    // over like any lock left behind.
    const p = await tempLog();
    const fs: LockFs = {
      ...REAL_FS,
      readFile: (path, encoding) =>
        ASIDE.test(path) ? Promise.reject(fsError("EIO", path)) : readFile(path, encoding),
    };
    const stderr = await capturingStderr(() =>
      appendAuditEntry(p, entry("a", "executed"), { ...DEFAULTS, fs }),
    );
    expect(await verifyAuditChain(p)).toEqual({ ok: true, count: 1 });
    expect(stderr).toContain("could not remove the audit-log lock");
    const left = JSON.parse(await readFile(`${await realpath(p)}.lock`, "utf8")) as { pid: number };
    expect(left.pid).toBe(process.pid);
  });

  test("is read again before the entry is written, rather than the entry given up", async () => {
    const p = await tempLog();
    const fault = firstTimes(1);
    const fs: LockFs = {
      ...REAL_FS,
      readFile: (path, encoding) =>
        path.endsWith(".lock") && fault.next()
          ? Promise.reject(fsError("ENOENT", path))
          : readFile(path, encoding),
    };
    await appendAuditEntry(p, entry("a", "executed"), { ...DEFAULTS, fs });
    expect(fault.fired()).toBe(1);
    expect(await verifyAuditChain(p)).toEqual({ ok: true, count: 1 });
  });

  test("that cannot be read before the entry is written writes nothing, and is released", async () => {
    const p = await tempLog();
    const fs: LockFs = {
      ...REAL_FS,
      readFile: (path, encoding) =>
        path.endsWith(".lock") ? Promise.reject(fsError("EIO", path)) : readFile(path, encoding),
    };
    await expect(appendAuditEntry(p, entry("a", "executed"), { ...DEFAULTS, fs })).rejects.toThrow(
      "back before writing, so the entry was not written",
    );
    expect(await verifyAuditChain(p)).toEqual({ ok: true, count: 0 });
    expect(await leftovers(p)).toEqual([]);
  });

  test("answered with ENOENT while it is created, its directory there, is waited out", async () => {
    const p = await tempLog();
    const fault = firstTimes(3);
    const fs: LockFs = {
      ...REAL_FS,
      open: (path, flags) =>
        flags === "wx" && path.endsWith(".lock") && fault.next()
          ? Promise.reject(fsError("ENOENT", path))
          : open(path, flags),
    };
    await appendAuditEntry(p, entry("a", "executed"), { ...DEFAULTS, fs });
    expect(fault.fired()).toBe(3);
    expect(await verifyAuditChain(p)).toEqual({ ok: true, count: 1 });
  });

  test("answered with ENOENT, then ESTALE, after it was opened is waited out", async () => {
    // An aged lock, so it is taken over once it can be inspected; the first two inspections find
    // it gone after opening it.
    const p = await tempLog();
    await plantLock(p, await lockBody(process.pid), HOUR_MS);
    const codes = ["ENOENT", "ESTALE"];
    const fs: LockFs = {
      ...REAL_FS,
      open: async (path, flags) => {
        const handle = await open(path, flags);
        const code = flags === "r" ? codes.shift() : undefined;
        if (code === undefined) return handle;
        return {
          readFile: handle.readFile.bind(handle),
          writeFile: handle.writeFile.bind(handle),
          close: handle.close.bind(handle),
          stat: (): Promise<never> => Promise.reject(fsError(code, path)),
        };
      },
    };
    await appendAuditEntry(p, entry("a", "executed"), { ...DEFAULTS, fs });
    expect(codes).toEqual([]);
    expect(await verifyAuditChain(p)).toEqual({ ok: true, count: 1 });
    expect(await leftovers(p)).toEqual([]);
  });

  test("answered with ENOENT because its directory is missing fails at once", async () => {
    const p = await tempLog();
    const fs: LockFs = {
      ...REAL_FS,
      open: (path, flags) =>
        flags === "wx" ? Promise.reject(fsError("ENOENT", path)) : open(path, flags),
      stat: (path) => Promise.reject(fsError("ENOENT", path)),
    };
    // Not waited out as a lock changing hands, which would end in "gave up after 250 ms".
    await expect(
      appendAuditEntry(p, entry("a", "executed"), { ...QUICK_TIMEOUT, fs }),
    ).rejects.toThrow("ENOENT: injected");
  });

  test("answered with ENOENT on every try, its directory there, times out naming it", async () => {
    const p = await tempLog();
    const fs: LockFs = {
      ...REAL_FS,
      open: (path, flags) =>
        flags === "wx" && path.endsWith(".lock")
          ? Promise.reject(fsError("ENOENT", path))
          : open(path, flags),
    };
    // Waited out as a lock changing hands, which may still be the real cause: the timeout says so.
    const pending = appendAuditEntry(p, entry("a", "executed"), { ...QUICK_TIMEOUT, fs });
    await expect(pending).rejects.toThrow("gave up after 250 ms waiting for its lock ");
    await expect(pending).rejects.toThrow(".lock (last seen: ENOENT); the entry was not written");
    expect(await verifyAuditChain(p)).toEqual({ ok: true, count: 0 });
  });

  test("taken over while the entry is written leaves the entry, and the append says so", async () => {
    // Only a writer stalled past staleMs can lose its lock between its last check and its write.
    // Here another writer's lock is put in its place just as the release moves it aside.
    const p = await tempLog();
    const fault = firstTimes(1);
    const fs: LockFs = {
      ...REAL_FS,
      rename: async (from, to) => {
        if (from.endsWith(".lock") && fault.next()) await writeFile(from, "another-writer");
        return rename(from, to);
      },
    };
    await expect(appendAuditEntry(p, entry("a", "executed"), { ...DEFAULTS, fs })).rejects.toThrow(
      "the entry was written, but another writer took over its lock while it was being written",
    );
    expect(fault.fired()).toBe(1);
    expect(await verifyAuditChain(p)).toEqual({ ok: true, count: 1 });
    // Given back, for the writer that holds it to release.
    expect(await readFile(`${await realpath(p)}.lock`, "utf8")).toBe("another-writer");
  });
});
