/** A lock left behind: who may take it over, and when. */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readlinkSync, rmSync, symlinkSync } from "node:fs";
import {
  mkdtemp,
  open,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import {
  DEFAULTS,
  entry,
  HOUR_MS,
  leftovers,
  plantLock,
  QUICK_TIMEOUT,
  REAL_FS,
  WRITER_SOURCE,
} from "../scripts/audit-chain-fixtures.ts";
import { appendAuditEntry, type LockFs, verifyAuditChain } from "./audit-chain.ts";

const tempDirs: string[] = [];

async function tempLog(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "nimbus-audit-"));
  tempDirs.push(dir);
  return join(dir, "audit.jsonl");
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
async function writeConcurrently(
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

/**
 * The pid of a process that has exited, checked to be gone: pids are reused, and quickly on
 * Windows, so a dead process's pid is only known dead once signal 0 says so.
 */
function exitedPid(): number {
  for (let i = 0; i < 20; i += 1) {
    const { pid } = Bun.spawnSync([process.execPath, "-e", ""], { windowsHide: true });
    try {
      process.kill(pid, 0);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ESRCH") return pid;
    }
  }
  throw new Error("every exited pid tried had already been reused");
}

/**
 * A process that, for `ms`, creates the lock and deletes it again as fast as it can — the way a
 * tool that deletes rather than renames would — then prints how many times it did. It says it has
 * started through a file, since its tight loop never yields to flush stdout.
 */
const CHURNER_SOURCE = [
  'import { closeSync, openSync, unlinkSync, writeFileSync, writeSync } from "node:fs";',
  "const [lockPath, ms, startedPath] = process.argv.slice(2);",
  "const end = Date.now() + Number(ms);",
  'writeFileSync(startedPath, "");',
  "let cycles = 0;",
  "while (Date.now() < end) {",
  "  let fd;",
  "  try {",
  '    fd = openSync(lockPath, "wx");',
  "  } catch {",
  "    continue;",
  "  }",
  '  writeSync(fd, "busy");',
  "  closeSync(fd);",
  "  try {",
  "    unlinkSync(lockPath);",
  "    cycles += 1;",
  "  } catch {}",
  "}",
  "process.stdout.write(String(cycles));",
].join("\n");

/** Whether this process may create a symlink: on Windows that takes developer mode or an admin. */
const CAN_SYMLINK = (() => {
  const dir = mkdtempSync(join(tmpdir(), "nimbus-audit-symlink-"));
  try {
    symlinkSync(join(dir, "target"), join(dir, "link"));
    return true;
  } catch {
    return false;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
})();

/** Run a command in a PID namespace of its own, as a container runs, or WSL beside Windows. */
const OWN_PID_NAMESPACE = [
  "unshare",
  "--user",
  "--map-root-user",
  "--pid",
  "--fork",
  "--kill-child",
  "--mount-proc",
];

/** Whether this process may do that: Linux, with unprivileged user namespaces allowed. */
const CAN_UNSHARE_PID = (() => {
  if (process.platform !== "linux") return false;
  try {
    const run = Bun.spawnSync([...OWN_PID_NAMESPACE, "true"], {
      stdout: "ignore",
      stderr: "ignore",
    });
    return run.exitCode === 0;
  } catch {
    return false;
  }
})();

afterAll(async () => {
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("a lock left behind", () => {
  test("by a process that has exited is taken over at once", async () => {
    // A connector killed mid-append — a client closing its stdio servers — leaves its lock behind.
    // Its pid is provably dead, so the lock is taken over without waiting for it to age: the wait
    // allowed here is far shorter than the age that would otherwise be needed.
    const p = await tempLog();
    await plantLock(p, await lockBody(exitedPid()));
    await appendAuditEntry(p, entry("after-crash", "executed"), {
      staleMs: HOUR_MS,
      timeoutMs: 10_000,
    });
    expect(await verifyAuditChain(p)).toEqual({ ok: true, count: 1 });
    expect(await leftovers(p)).toEqual([]);
  });

  test("by a live holder is waited for, and the append then fails closed", async () => {
    const p = await tempLog();
    const body = await lockBody(process.pid);
    const lockPath = await plantLock(p, body);
    const pending = appendAuditEntry(p, entry("blocked", "executed"), QUICK_TIMEOUT);
    await expect(pending).rejects.toThrow("gave up after 250 ms waiting for its lock ");
    // The lock is named by the log's own path, every symlink resolved: on macOS the temp directory
    // is one.
    await expect(pending).rejects.toThrow(
      `${await realpath(p)}.lock, held by process ${process.pid}; the entry was not written`,
    );
    // Nothing written, and the live holder's lock untouched.
    expect(await leftovers(p)).toEqual([basename(lockPath)]);
    expect(await readFile(lockPath, "utf8")).toBe(body);
    expect(await verifyAuditChain(p)).toEqual({ ok: true, count: 0 });
  });

  test("by a live holder is tried again after a growing wait, not in a busy loop", async () => {
    const p = await tempLog();
    await plantLock(p, await lockBody(process.pid));
    let creates = 0;
    const fs: LockFs = {
      ...REAL_FS,
      open: (path, flags) => {
        if (flags === "wx" && path.endsWith(".lock")) creates += 1;
        return open(path, flags);
      },
    };
    await expect(
      appendAuditEntry(p, entry("blocked", "executed"), { ...QUICK_TIMEOUT, fs }),
    ).rejects.toThrow("gave up after 250 ms waiting for its lock ");
    // Waits of 2, 4, 8 … 64 ms fit about nine tries in 250 ms. With none it is hundreds.
    expect(creates).toBeGreaterThan(1);
    expect(creates).toBeLessThan(40);
  });

  test("older than staleMs is taken over even though its holder still runs", async () => {
    // A pid can be reused by an unrelated process, so a live pid alone cannot hold a log forever.
    const p = await tempLog();
    await plantLock(p, await lockBody(process.pid), HOUR_MS);
    await appendAuditEntry(p, entry("after-stale", "executed"));
    expect(await verifyAuditChain(p)).toEqual({ ok: true, count: 1 });
    expect(await leftovers(p)).toEqual([]);
  });

  test("with no body — its holder died between creating and writing it — is judged by age", async () => {
    const fresh = await tempLog();
    await plantLock(fresh, "");
    await expect(appendAuditEntry(fresh, entry("x", "executed"), QUICK_TIMEOUT)).rejects.toThrow(
      /gave up after 250 ms/,
    );

    const old = await tempLog();
    await plantLock(old, "", HOUR_MS);
    await appendAuditEntry(old, entry("x", "executed"));
    expect(await verifyAuditChain(old)).toEqual({ ok: true, count: 1 });
    expect(await leftovers(old)).toEqual([]);
  });

  /** A lock in `body`, fresh, is waited for until the append gives up; aged, it is taken over. */
  async function judgedByAgeAlone(body: string): Promise<void> {
    const fresh = await tempLog();
    await plantLock(fresh, body);
    await expect(appendAuditEntry(fresh, entry("x", "executed"), QUICK_TIMEOUT)).rejects.toThrow(
      /gave up after 250 ms/,
    );

    const old = await tempLog();
    await plantLock(old, body, HOUR_MS);
    await appendAuditEntry(old, entry("x", "executed"));
    expect(await verifyAuditChain(old)).toEqual({ ok: true, count: 1 });
  }

  test("from another host is judged by age alone, never by a pid this host cannot see", async () => {
    // The pid is dead HERE, which says nothing about a process on the machine that wrote it.
    await judgedByAgeAlone(await lockBody(exitedPid(), { host: `${hostname()}-elsewhere` }));
  });

  test("from another pid space under this hostname is judged by age alone", async () => {
    // A process in another PID namespace is invisible to this one's probe, so its pid reads as
    // exited while it runs. WSL beside Windows, both under one hostname, took over each other's live
    // locks at once that way, and broke the chain; so can a container that keeps its host's name.
    const { pidSpace } = await ownLock();
    expect(pidSpace).toBeString();
    await judgedByAgeAlone(await lockBody(exitedPid(), { pidSpace: `${pidSpace} elsewhere` }));
  });

  test("naming no pid space is judged by age alone", async () => {
    // What a writer leaves when it cannot read its own pid space, and so cannot vouch for its pid.
    const body = JSON.parse(await lockBody(exitedPid())) as Record<string, unknown>;
    await judgedByAgeAlone(
      JSON.stringify(Object.fromEntries(Object.entries(body).filter(([k]) => k !== "pidSpace"))),
    );
  });

  test("names the pid space its holder's pid belongs to", async () => {
    // On Linux, the PID namespace the pid was taken in; elsewhere, the platform, so that a pid from
    // WSL is never looked up among Windows processes.
    const { pidSpace } = await ownLock();
    if (process.platform === "linux") {
      expect(pidSpace).toContain(readlinkSync("/proc/self/ns/pid"));
    } else {
      expect(pidSpace).toBe(process.platform);
    }
  });

  test("that another process keeps deleting by hand is waited out, never an error", async () => {
    // Windows answers an open of a file that is being deleted with EPERM, not ENOENT, until the
    // deleting handle closes. A waiting writer took that for a failure to read the lock and refused
    // its write: one run in sixty of the cross-process test above, which releases its lock by
    // deleting it. Here the lock is deleted thousands of times while appends wait on it.
    const p = await tempLog();
    const dir = await mkdtemp(join(tmpdir(), "nimbus-audit-churn-"));
    tempDirs.push(dir);
    const script = join(dir, "churner.ts");
    const started = join(dir, "started");
    await writeFile(script, CHURNER_SOURCE);
    const churner = Bun.spawn([process.execPath, script, `${p}.lock`, "2000", started], {
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
    try {
      while (!(await readdir(dir)).includes("started")) await Bun.sleep(5);
      let appended = 0;
      const until = Date.now() + 1000;
      while (Date.now() < until) {
        await appendAuditEntry(p, entry(`t${appended}`, "executed"), {
          staleMs: HOUR_MS,
          timeoutMs: 10_000,
        });
        appended += 1;
      }
      expect(await churner.exited).toBe(0);
      // The premise: the lock really was being deleted all the while.
      expect(Number(await new Response(churner.stdout).text())).toBeGreaterThan(100);
      expect(await verifyAuditChain(p)).toEqual({ ok: true, count: appended });
    } finally {
      churner.kill();
    }
  }, 30_000);

  test("is taken over by one writer at a time: a takeover under way is waited for", async () => {
    // The lock's holder is dead, but another writer is in the middle of taking it over. Acting on
    // the same judgement could remove the fresh lock that writer is about to take.
    const p = await tempLog();
    const lockPath = await plantLock(p, await lockBody(exitedPid()));
    await writeFile(`${lockPath}.takeover`, "another-writer");
    await expect(appendAuditEntry(p, entry("x", "executed"), QUICK_TIMEOUT)).rejects.toThrow(
      /gave up after 250 ms/,
    );
    expect((await leftovers(p)).sort()).toEqual([
      basename(lockPath),
      `${basename(lockPath)}.takeover`,
    ]);
  });

  test("is still taken over when a writer died in the middle of taking it over", async () => {
    // A takeover lock is held for a moment, so an old one is abandoned too. Left in place it would
    // block every takeover, and with them every write, until someone deleted it by hand.
    const p = await tempLog();
    const lockPath = await plantLock(p, await lockBody(exitedPid()));
    await writeFile(`${lockPath}.takeover`, "dead-writer");
    const then = new Date(Date.now() - HOUR_MS);
    await utimes(`${lockPath}.takeover`, then, then);
    await appendAuditEntry(p, entry("x", "executed"), { staleMs: 10_000, timeoutMs: 5_000 });
    expect(await verifyAuditChain(p)).toEqual({ ok: true, count: 1 });
    expect(await leftovers(p)).toEqual([]);
  });

  test("found by several processes at once is taken over once, and every entry still chains", async () => {
    // Every writer is already waiting on the lock when it ages past staleMs, so all of them judge
    // it abandoned together and race to take it over. Before takeovers took a lock of their own, a
    // slower writer could move aside the fresh lock a faster one had just taken, and the faster one
    // then refused its own entry: one run in thirty with four writers, and in the full suite.
    const p = await tempLog();
    const writers = 8;
    await writeConcurrently(p, writers, 5, async (lockPath) => {
      const then = new Date(Date.now() - HOUR_MS);
      await utimes(lockPath, then, then);
    });
    expect(await verifyAuditChain(p)).toEqual({ ok: true, count: writers * 5 });
    expect(await leftovers(p)).toEqual([]);
  }, 60_000);

  test.skipIf(!CAN_UNSHARE_PID)(
    "held by a process in another PID namespace under this hostname is not taken over while it runs",
    async () => {
      // Half the writers run in a PID namespace of their own, the way WSL runs beside Windows or a
      // container beside its host, and all under this host's name. Each side sees the other's pids
      // as exited, so before locks named their pid space, writers took over live locks at once.
      const p = await tempLog();
      const writers = 6;
      const each = 40;
      const namespaces = await writeConcurrently(
        p,
        writers,
        each,
        (lockPath) => rm(lockPath),
        (k) => (k % 2 === 0 ? OWN_PID_NAMESPACE : []),
      );
      // The premise: half the writers really did run in another PID namespace.
      const here = readlinkSync("/proc/self/ns/pid");
      expect(namespaces.filter((ns) => ns !== here)).toHaveLength(writers / 2);
      expect(await verifyAuditChain(p)).toEqual({ ok: true, count: writers * each });
      expect(await leftovers(p)).toEqual([]);
    },
    60_000,
  );

  test.skipIf(!CAN_SYMLINK)(
    "is the one beside the file a symlinked log path points to",
    async () => {
      // A lock beside the symlink would be a second lock for one file: two writers naming the log two
      // ways would race as if there were none. The symlink is made before the log exists, the way a
      // dotfiles manager would.
      const p = await tempLog();
      const alias = join(dirname(p), "alias.jsonl");
      await symlink(p, alias);
      await plantLock(p, await lockBody(process.pid));
      await expect(appendAuditEntry(alias, entry("x", "executed"), QUICK_TIMEOUT)).rejects.toThrow(
        /gave up after 250 ms/,
      );

      await rm(`${p}.lock`);
      await appendAuditEntry(alias, entry("x", "executed"));
      await appendAuditEntry(p, entry("y", "executed"));
      expect(await verifyAuditChain(p)).toEqual({ ok: true, count: 2 });
      expect(await leftovers(p)).toEqual(["alias.jsonl"]);
    },
  );
});
