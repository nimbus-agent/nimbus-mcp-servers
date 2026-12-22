/** The controls that hold whatever the client does: scope, `refuseBefore`, budget, audit. */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";

import {
  kitConfig,
  ok,
  registerAndGet,
  restoreKitEnvAfterEach,
  serverWith,
  tempAuditPath,
} from "../scripts/consent-kit-fixtures.ts";
import { verifyAuditChain } from "./audit-chain.ts";
import { resetConnectorModeForTests, setConnectorMode } from "./connector-mode.ts";
import { createWriteToolRegistrar } from "./consent-kit.ts";

restoreKitEnvAfterEach();

describe("client-independent controls", () => {
  beforeEach(() => {
    resetConnectorModeForTests();
    setConnectorMode("standalone");
  });
  afterEach(() => {
    resetConnectorModeForTests();
  });

  test("an out-of-scope target refuses BEFORE prompting — no human is asked to allow it", async () => {
    let prompted = 0;
    const srv = serverWith(() => {
      prompted += 1;
      return Promise.resolve({ action: "accept", content: { confirm: true } });
    });
    const call = registerAndGet(srv, async () => ok(), { scope: "repo:acme/api" });
    const res = await call({ branch: "acme/other" });
    expect(prompted).toBe(0);
    expect(JSON.stringify(res)).toMatch(/out of scope/i);
  });

  test("with scopeTargetsOf, EVERY target must be in scope, and the first one outside is named, before prompting", async () => {
    let prompted = 0;
    let ran = 0;
    const srv = serverWith(() => {
      prompted += 1;
      return Promise.resolve({ action: "accept", content: { confirm: true } });
    });
    process.env["NIMBUS_MCP_TEST_WRITE_SCOPE"] = "repo:acme/api,repo:acme/web";
    process.env["NIMBUS_MCP_WRITE_BUDGET"] = "10";
    delete process.env["NIMBUS_MCP_AUDIT_LOG"];
    const reg = createWriteToolRegistrar(srv, kitConfig(srv));
    reg(
      "github_multi_write",
      {
        mutates: "repo.multi",
        recoverable: true,
        // Names the call in the audit log; what scope is checked against is the list below.
        scopeTargetOf: (a: { repos: string[] }) => ({ kind: "repo", value: a.repos.join(" ") }),
        scopeTargetsOf: (a: { repos: string[] }) =>
          a.repos.map((value) => ({ kind: "repo", value })),
      },
      "Touch several repos.",
      z.object({ repos: z.array(z.string()) }),
      async () => {
        ran += 1;
        return ok();
      },
    );
    const cb = srv.captured;
    if (cb === undefined) throw new Error("tool was not registered");

    const refused = await cb({ repos: ["acme/api", "acme/secret", "acme/other"] });
    expect(JSON.stringify(refused)).toContain(
      "out of scope: repo:acme/secret is not in NIMBUS_MCP_TEST_WRITE_SCOPE",
    );
    expect(prompted).toBe(0);
    expect(ran).toBe(0);

    // An empty list is not "nothing to check": a write that names no target is refused.
    const none = await cb({ repos: [] });
    expect(JSON.stringify(none)).toContain("out of scope");
    expect(ran).toBe(0);

    await cb({ repos: ["acme/api", "acme/web"] });
    expect(prompted).toBe(1);
    expect(ran).toBe(1);
  });

  test("refuseBefore refuses BEFORE scope, budget and prompt, and is audited as refused", async () => {
    const dir = await mkdtemp(join(tmpdir(), "consent-refuse-before-"));
    const log = join(dir, "audit.jsonl");
    let prompted = 0;
    let ran = 0;
    const srv = serverWith(() => {
      prompted += 1;
      return Promise.resolve({ action: "accept", content: { confirm: true } });
    });
    // Out of scope AND budget 1: the refusal still names refuseBefore's reason, so it ran first.
    const call = registerAndGet(
      srv,
      async () => {
        ran += 1;
        return ok();
      },
      {
        scope: "repo:elsewhere",
        budget: 1,
        auditLog: log,
        refuseBefore: (a) => (a.branch === "bad" ? "bad is refused" : undefined),
      },
    );
    expect(JSON.stringify(await call({ branch: "bad" }))).toContain("bad is refused");
    expect(prompted).toBe(0);
    expect(ran).toBe(0);
    const entries = (await readFile(log, "utf8"))
      .trimEnd()
      .split("\n")
      .map(
        (l) => (JSON.parse(l) as { entry: { outcome: string; detail: { reason?: string } } }).entry,
      );
    expect(entries.map((e) => [e.outcome, e.detail.reason])).toEqual([
      ["refused", "bad is refused"],
    ]);
    await rm(dir, { recursive: true, force: true });
  });

  test("refuseBefore returning undefined leaves the normal path untouched", async () => {
    let prompted = 0;
    const srv = serverWith(() => {
      prompted += 1;
      return Promise.resolve({ action: "accept", content: { confirm: true } });
    });
    let ran = 0;
    const call = registerAndGet(
      srv,
      async () => {
        ran += 1;
        return ok();
      },
      { refuseBefore: () => undefined },
    );
    await call({ branch: "acme/api" });
    expect([prompted, ran]).toEqual([1, 1]);
  });

  test("an EMPTY scope refuses every mutation — unset is not unrestricted", async () => {
    const srv = serverWith(() => Promise.resolve({ action: "accept", content: { confirm: true } }));
    const call = registerAndGet(srv, async () => ok(), { scope: undefined });
    expect(JSON.stringify(await call({ branch: "acme/api" }))).toMatch(/out of scope/i);
  });

  test("budget exhaustion takes the tool out of the list AND still refuses a call that arrives", async () => {
    let unregistered = 0;
    const srv = serverWith(() => Promise.resolve({ action: "accept", content: { confirm: true } }));
    srv.onUnregister = () => {
      unregistered += 1;
    };
    const call = registerAndGet(srv, async () => ok(), { scope: "repo:acme/api", budget: 1 });
    await call({ branch: "acme/api" });
    expect(unregistered).toBe(1);
    expect(srv.listed()).toEqual([]);
    // A client that still holds the old list reaches the handler, which refuses.
    expect(JSON.stringify(await call({ branch: "acme/api" }))).toMatch(/budget/i);
  });

  test("a spent budget refuses BEFORE prompting — no human is asked to approve the impossible", async () => {
    // The re-check after consent would keep the count right on its own; this check, before
    // consent, is what keeps a human from being asked to approve a write that cannot happen.
    let prompted = 0;
    const srv = serverWith(() => {
      prompted += 1;
      return Promise.resolve({ action: "accept", content: { confirm: true } });
    });
    const call = registerAndGet(srv, async () => ok(), { scope: "repo:acme/api", budget: 1 });
    await call({ branch: "acme/api" });
    expect(JSON.stringify(await call({ branch: "acme/api" }))).toMatch(/budget exhausted/i);
    expect(prompted).toBe(1);
  });

  test("approved calls in flight together cannot overrun the budget", async () => {
    // The server runs each request's handler as it arrives, so a client that sends several tool
    // calls without waiting has them all past the pre-consent budget check before any of them has
    // spent from it. Measured through the real argocd entry point before the fix: under a budget
    // of 1, three such approved syncs all reached the network.
    let executed = 0;
    const outcomes: string[] = [];
    const srv = serverWith(() => Promise.resolve({ action: "accept", content: { confirm: true } }));
    srv.sendLoggingMessage = (p) => {
      outcomes.push((p.data as { outcome: string }).outcome);
      return Promise.resolve();
    };
    const call = registerAndGet(
      srv,
      async () => {
        executed += 1;
        return ok();
      },
      { scope: "repo:acme/api", budget: 1 },
    );

    const answers = await Promise.all([1, 2, 3].map(() => call({ branch: "acme/api" })));

    expect(executed).toBe(1);
    expect(
      answers.filter((a) => JSON.stringify(a).includes("write budget exhausted")),
    ).toHaveLength(2);
    // All three were put to the human and approved: the budget, not the human, stopped two.
    expect(outcomes.filter((o) => o === "accepted")).toHaveLength(3);
    expect(outcomes.filter((o) => o === "refused")).toHaveLength(2);
    expect(outcomes.filter((o) => o === "executed")).toHaveLength(1);
  });

  test("a write approved after the budget ran out is refused, and the log says it was approved", async () => {
    // Two writes are put to the human together under a budget of one. The second is approved first
    // and spends the budget; the first is approved after that and must not run. Its audit entry
    // has to say the budget stopped it AFTER a human said yes, which `budget exhausted` alone
    // would not: that reason is also what a refusal before any prompt records.
    let prompts = 0;
    const approvals: Array<() => void> = [];
    let onPrompt = (): void => undefined;
    const nextPrompt = (): Promise<void> =>
      new Promise((resolve) => {
        onPrompt = () => resolve();
      });
    const approve = (i: number): void => {
      const go = approvals[i];
      if (go === undefined) throw new Error(`prompt ${String(i)} is not open`);
      go();
    };
    const srv = serverWith(() => {
      prompts += 1;
      // Only the first two writes may be put to the human, which is asserted below. A third
      // prompt is answered at once, so that failure is reported instead of waiting forever.
      if (prompts > 2) return Promise.resolve({ action: "accept", content: { confirm: true } });
      return new Promise((resolve) => {
        approvals.push(() => resolve({ action: "accept", content: { confirm: true } }));
        onPrompt();
      });
    });
    let executed = 0;
    const log = await tempAuditPath();
    const call = registerAndGet(
      srv,
      async () => {
        executed += 1;
        return ok();
      },
      { scope: "repo:acme/api", budget: 1, auditLog: log },
    );

    // Each race ends when the call's prompt opens, or when the call ends without one, so a call
    // that never prompts fails the length check below instead of stalling the test.
    let open = nextPrompt();
    const first = call({ branch: "acme/api" });
    await Promise.race([open, first]);
    open = nextPrompt();
    const second = call({ branch: "acme/api" });
    await Promise.race([open, second]);
    expect(approvals).toHaveLength(2);

    approve(1);
    expect(JSON.stringify(await second)).not.toContain("budget exhausted");
    approve(0);
    expect(JSON.stringify(await first)).toContain("write budget exhausted for this session");
    // With the budget spent, a third write is refused before anyone is asked.
    expect(JSON.stringify(await call({ branch: "acme/api" }))).toContain("write budget exhausted");

    expect(prompts).toBe(2);
    expect(executed).toBe(1);
    type Line = { entry: { outcome: string; detail: { reason?: string } } };
    const entries = (await readFile(log, "utf8"))
      .trimEnd()
      .split("\n")
      .map((l) => (JSON.parse(l) as Line).entry);
    expect(entries.map((e) => [e.outcome, e.detail.reason])).toEqual([
      ["requested", undefined],
      ["requested", undefined],
      ["accepted", undefined],
      ["executed", undefined],
      ["accepted", undefined],
      ["refused", "budget exhausted after approval"],
      ["refused", "budget exhausted"],
    ]);
    expect(await verifyAuditChain(log)).toMatchObject({ ok: true });
  });

  test("approved calls in flight together leave one intact chain in the audit log", async () => {
    // The calls' records interleave — every call is approved before any executes — and each one
    // links to the record actually written before it. They used to read the same tail and link to
    // the same predecessor, so the chain broke at the second record.
    const calls = 5;
    const log = await tempAuditPath();
    const srv = serverWith(() => Promise.resolve({ action: "accept", content: { confirm: true } }));
    const call = registerAndGet(srv, async () => ok(), { scope: "repo:acme/api", auditLog: log });

    await Promise.all(Array.from({ length: calls }, () => call({ branch: "acme/api" })));

    expect(await verifyAuditChain(log)).toEqual({ ok: true, count: calls * 3 });
    const outcomes = (await readFile(log, "utf8"))
      .trimEnd()
      .split("\n")
      .map((l) => (JSON.parse(l) as { entry: { outcome: string } }).entry.outcome);
    for (const outcome of ["requested", "accepted", "executed"]) {
      expect(outcomes.filter((o) => o === outcome)).toHaveLength(calls);
    }
  });

  test("capturePreState runs before the mutation and reaches the audit log", async () => {
    const srv = serverWith(() => Promise.resolve({ action: "accept", content: { confirm: true } }));
    const log = await tempAuditPath();
    const call = registerAndGet(srv, async () => ok(), {
      scope: "repo:acme/api",
      auditLog: log,
    });
    await call({ branch: "acme/api" });
    const text = await readFile(log, "utf8");
    expect(text).toContain('"preState"');
    expect(text).toContain("abc");
    expect(await verifyAuditChain(log)).toMatchObject({ ok: true });
  });

  test("a refusal is audited too — the log records what was NOT allowed", async () => {
    const srv = serverWith(() => Promise.resolve({ action: "decline" }));
    const log = await tempAuditPath();
    const call = registerAndGet(srv, async () => ok(), {
      scope: "repo:acme/api",
      auditLog: log,
    });
    await call({ branch: "acme/api" });
    expect(await readFile(log, "utf8")).toContain('"declined"');
  });
});
