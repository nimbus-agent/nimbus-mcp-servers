import { afterAll, describe, expect, test } from "bun:test";
import {
  link,
  mkdtemp,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  unlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AuditEntry,
  type AuditLockOptions,
  appendAuditEntry,
  type LockFs,
  verifyAuditChain,
} from "./audit-chain.ts";

// What a writer does when the release of its own lock fails at the rename that claims it: the
// one step of the release that `audit-chain.test.ts` never fails.

const REAL_FS: LockFs = { open, readFile, rename, link, unlink, stat };
const DEFAULTS: AuditLockOptions = { staleMs: 10_000, timeoutMs: 30_000 };
const tempDirs: string[] = [];

afterAll(async () => {
  await Promise.all(tempDirs.map((d) => rm(d, { recursive: true, force: true })));
});

async function tempLog(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "nimbus-audit-release-"));
  tempDirs.push(dir);
  return join(dir, "audit.jsonl");
}

function entry(): AuditEntry {
  return {
    ts: "2026-08-23T00:00:00.000Z",
    tool: "t",
    outcome: "executed",
    connector: "x",
    detail: {},
  };
}

function fsError(code: string, path: string): Error {
  return Object.assign(new Error(`${code}: injected, '${path}'`), { code, path });
}

/** An fs whose rename of the lock itself (the release) fails with `code`. */
function failingRelease(code: string): LockFs {
  return {
    ...REAL_FS,
    rename: (from, to) =>
      String(from).endsWith(".lock")
        ? Promise.reject(fsError(code, String(from)))
        : rename(from, to),
  };
}

async function capturingStderr(body: () => Promise<void>): Promise<string> {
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

describe("releasing the lock after a written entry", () => {
  test("a lock that is gone at release says the entry was written but the lock was lost", async () => {
    const p = await tempLog();
    const fs = failingRelease("ENOENT");
    await expect(appendAuditEntry(p, entry(), { ...DEFAULTS, fs })).rejects.toThrow(
      "the entry was written, but another writer took over its lock",
    );
    // The entry itself stands: only the lock's fate is in doubt.
    expect(await verifyAuditChain(p)).toEqual({ ok: true, count: 1 });
  });

  test("a rename that fails for any other reason is logged on stderr, and the append stands", async () => {
    const p = await tempLog();
    const fs = failingRelease("EACCES");
    const stderr = await capturingStderr(() => appendAuditEntry(p, entry(), { ...DEFAULTS, fs }));
    expect(stderr).toContain("could not remove the audit-log lock");
    expect(stderr).toContain("EACCES: injected");
    expect(await verifyAuditChain(p)).toEqual({ ok: true, count: 1 });
    // The lock was never moved, so it is still beside the log for the next writer to take over.
    const dir = join(p, "..");
    expect(await readdir(await realpath(dir))).toContain("audit.jsonl.lock");
  });
});

describe("creating the lock", () => {
  test("an error that is not the lock changing hands is thrown at once, not waited out", async () => {
    // EACCES is no sign that another writer is mid-rename (ENOENT/ESTALE) or, on Windows, mid-delete
    // (EPERM/EBUSY): retrying would only hide a real permission problem until the timeout.
    const p = await tempLog();
    let opens = 0;
    const fs: LockFs = {
      ...REAL_FS,
      open: (path, flags) => {
        if (String(path).endsWith(".lock")) {
          opens += 1;
          return Promise.reject(fsError("EACCES", String(path)));
        }
        return open(path, flags);
      },
    };
    await expect(appendAuditEntry(p, entry(), { ...DEFAULTS, fs })).rejects.toThrow(
      "EACCES: injected",
    );
    expect(opens).toBe(1);
    expect(await verifyAuditChain(p)).toEqual({ ok: true, count: 0 });
  });
});
