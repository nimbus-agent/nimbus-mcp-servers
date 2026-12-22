/** What a standalone write records and reports when a capture, a handler or the log fails. */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { appendFile, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { McpListResult } from "@nimbus-dev/sdk/connector-kit";
import { z } from "zod";

import {
  ok,
  registerAndGet,
  restoreKitEnvAfterEach,
  serverWith,
  tempAuditPath,
} from "../scripts/consent-kit-fixtures.ts";
import { resetConnectorModeForTests, setConnectorMode } from "./connector-mode.ts";
import { createWriteToolRegistrar } from "./consent-kit.ts";

restoreKitEnvAfterEach();

describe("pre-state capture failure", () => {
  beforeEach(() => {
    resetConnectorModeForTests();
    setConnectorMode("standalone");
  });
  afterEach(() => {
    resetConnectorModeForTests();
  });

  test("a THROWING capturePreState does not block an approved mutation", async () => {
    // Refusing here would turn a transient read error into a blocked action the owner had already
    // approved. The behaviour shipped in Part 1; nothing proved it until now.
    let mutated = 0;
    const srv = serverWith(() => Promise.resolve({ action: "accept", content: { confirm: true } }));
    const log = await tempAuditPath();
    // BEFORE the registrar is constructed: it reads scope and audit-log env once, at startup, so
    // the model can never influence them mid-session. Setting them afterwards is a no-op.
    process.env["NIMBUS_MCP_TEST_WRITE_SCOPE"] = "repo:acme/api";
    process.env["NIMBUS_MCP_AUDIT_LOG"] = log;
    const reg = createWriteToolRegistrar(srv, {
      connector: "github",
      scopeEnv: "NIMBUS_MCP_TEST_WRITE_SCOPE",
      scopeKinds: ["repo"],
    });
    reg(
      "github_branch_delete",
      {
        mutates: "github.branch.delete",
        recoverable: false,
        capturePreState: () => Promise.reject(new Error("ref lookup failed")),
        scopeTargetOf: (a: { branch: string }) => ({ kind: "repo", value: a.branch }),
      },
      "Delete a branch.",
      z.object({ branch: z.string() }),
      async () => {
        mutated += 1;
        return ok();
      },
    );
    srv.handshake();
    const cb = srv.captured;
    if (cb === undefined) throw new Error("tool was not registered");
    await cb({ branch: "acme/api" });

    expect(mutated).toBe(1);
    const text = await readFile(log, "utf8");
    // The failure is RECORDED, so the audit trail says the pre-state is missing rather than
    // silently implying none was needed.
    expect(text).toContain("captureFailed");
    expect(text).toContain("ref lookup failed");
    expect(text).toContain('"executed"');
  });
});

describe("standalone outcomes at the edges", () => {
  beforeEach(() => {
    resetConnectorModeForTests();
    setConnectorMode("standalone");
  });
  afterEach(() => {
    resetConnectorModeForTests();
  });

  /** The audit entries a log holds, in order. */
  async function entries(log: string): Promise<{ outcome: string; detail: unknown }[]> {
    return (await readFile(log, "utf8"))
      .trimEnd()
      .split("\n")
      .map((l) => (JSON.parse(l) as { entry: { outcome: string; detail: unknown } }).entry);
  }

  /** Register one approved write whose pre-state capture and handler are given. */
  function registered(
    log: string,
    capture: () => Promise<Record<string, unknown>>,
    handler: () => Promise<McpListResult>,
  ): (args: unknown) => Promise<McpListResult> {
    const srv = serverWith(() => Promise.resolve({ action: "accept", content: { confirm: true } }));
    process.env["NIMBUS_MCP_TEST_WRITE_SCOPE"] = "repo:acme/api";
    process.env["NIMBUS_MCP_AUDIT_LOG"] = log;
    const reg = createWriteToolRegistrar(srv, {
      connector: "github",
      scopeEnv: "NIMBUS_MCP_TEST_WRITE_SCOPE",
      scopeKinds: ["repo"],
    });
    reg(
      "github_branch_delete",
      {
        mutates: "github.branch.delete",
        recoverable: false,
        capturePreState: capture,
        scopeTargetOf: (a: { branch: string }) => ({ kind: "repo", value: a.branch }),
      },
      "Delete a branch.",
      z.object({ branch: z.string() }),
      handler,
    );
    srv.handshake();
    const cb = srv.captured;
    if (cb === undefined) throw new Error("tool was not registered");
    return cb;
  }

  test("a pre-state capture that rejects with a non-Error still records why", async () => {
    const log = await tempAuditPath();
    const call = registered(
      log,
      () => Promise.reject("ref service unavailable"),
      () => Promise.resolve(ok()),
    );
    await call({ branch: "acme/api" });
    const executed = (await entries(log)).find((e) => e.outcome === "executed");
    expect(executed?.detail).toEqual({
      target: { kind: "repo", value: "acme/api" },
      preState: { captureFailed: "ref service unavailable" },
    });
  });

  test("a mutation that throws a non-Error is audited as failed and still rejects", async () => {
    const log = await tempAuditPath();
    const call = registered(
      log,
      () => Promise.resolve({ sha: "abc" }),
      () => Promise.reject("remote said no"),
    );
    // The tool's own text reaches the client, whatever kind of value was thrown.
    await expect(call({ branch: "acme/api" })).rejects.toThrow("remote said no");
    const all = await entries(log);
    expect(all.map((e) => e.outcome)).toEqual(["requested", "accepted", "failed"]);
    expect(all[2]?.detail).toEqual({
      target: { kind: "repo", value: "acme/api" },
      preState: { sha: "abc" },
      error: "remote said no",
    });
  });

  test("a write whose audit entry cannot be written is never put to the human, and never runs", async () => {
    // The durable log is the operator's record of every write. If its first entry cannot land —
    // here the log's directory does not exist — the write must not go ahead unrecorded.
    let prompted = 0;
    let mutated = 0;
    const srv = serverWith(() => {
      prompted += 1;
      return Promise.resolve({ action: "accept", content: { confirm: true } });
    });
    const call = registerAndGet(
      srv,
      async () => {
        mutated += 1;
        return ok();
      },
      { auditLog: join(dirname(await tempAuditPath()), "missing", "audit.jsonl") },
    );
    await expect(call({ branch: "acme/api" })).rejects.toThrow(/ENOENT/);
    expect(prompted).toBe(0);
    expect(mutated).toBe(0);
  });

  test("each record is in the durable log before the client is told of it", async () => {
    // The second channel of a record (a client log message in gateway mode, a stderr line in
    // standalone mode) can fail, and can be the last thing the process does. So the durable append
    // comes first, and the second channel never precedes the line it reports.
    const log = await tempAuditPath();
    const seen: { outcome: string; lastLogged: string | undefined }[] = [];
    const srv = serverWith(() => Promise.resolve({ action: "accept", content: { confirm: true } }));
    srv.sendLoggingMessage = async (p) => {
      const lines = (await readFile(log, "utf8").catch(() => "")).trimEnd().split("\n");
      const last = lines.at(-1);
      seen.push({
        outcome: (p.data as { outcome: string }).outcome,
        lastLogged:
          last === undefined || last === ""
            ? undefined
            : (JSON.parse(last) as { entry: { outcome: string } }).entry.outcome,
      });
    };
    const call = registerAndGet(srv, async () => ok(), { auditLog: log });
    await call({ branch: "acme/api" });
    expect(seen).toEqual(
      ["requested", "accepted", "executed"].map((o) => ({ outcome: o, lastLogged: o })),
    );
  });

  test("a client that has gone away cannot keep a write's records out of the durable log", async () => {
    // Every send rejects, as one does once the transport is closed. The write still runs, and its
    // records all land: the client channel is best effort, the durable log is not.
    const log = await tempAuditPath();
    let mutated = 0;
    const srv = serverWith(() => Promise.resolve({ action: "accept", content: { confirm: true } }));
    srv.sendLoggingMessage = () => Promise.reject(new Error("Not connected"));
    const call = registerAndGet(
      srv,
      async () => {
        mutated += 1;
        return ok();
      },
      { auditLog: log },
    );
    await call({ branch: "acme/api" });
    expect(mutated).toBe(1);
    const outcomes = (await readFile(log, "utf8"))
      .trimEnd()
      .split("\n")
      .map((l) => (JSON.parse(l) as { entry: { outcome: string } }).entry.outcome);
    expect(outcomes).toEqual(["requested", "accepted", "executed"]);
  });

  test("a write that ran is not recorded as failed when recording that it ran fails", async () => {
    // Recording `executed` shared the mutation's `catch`, so a failure to append it was recorded
    // as the mutation failing — of a write that had in fact run. Here the mutation itself leaves
    // the log with a last line nothing can be linked after, so that one append fails.
    const log = await tempAuditPath();
    const outcomes: string[] = [];
    let mutated = 0;
    const srv = serverWith(() => Promise.resolve({ action: "accept", content: { confirm: true } }));
    srv.sendLoggingMessage = (p) => {
      outcomes.push((p.data as { outcome: string }).outcome);
      return Promise.resolve();
    };
    const call = registerAndGet(
      srv,
      async () => {
        mutated += 1;
        await appendFile(log, "torn\n");
        return ok();
      },
      { auditLog: log },
    );
    await expect(call({ branch: "acme/api" })).rejects.toThrow(
      "github_branch_delete ran, but recording that it ran failed: ",
    );
    expect(mutated).toBe(1);
    // The logging channel is told of every record attempted, after the durable log has had its
    // turn, the one whose append failed included: `executed`, and never `failed`.
    expect(outcomes).toEqual(["requested", "accepted", "executed"]);
    // Nothing was appended after the line the mutation left: in particular, no `failed`.
    const lines = (await readFile(log, "utf8")).trimEnd().split("\n");
    expect(lines.at(-1)).toBe("torn");
    expect(
      lines
        .slice(0, -1)
        .map((l) => (JSON.parse(l) as { entry: { outcome: string } }).entry.outcome),
    ).toEqual(["requested", "accepted"]);
  });

  test("a write that fails, and whose failure cannot be recorded, still reports its own error", async () => {
    // A tool that threw may have changed something before it did. When recording `failed` failed
    // as well, its error replaced the tool's, and the caller saw only that the audit log could not
    // be written — which reads as a write that never started, and so as one safe to try again.
    // Here the tool leaves the log with a last line nothing can be linked after, then throws.
    const log = await tempAuditPath();
    const outcomes: string[] = [];
    const srv = serverWith(() => Promise.resolve({ action: "accept", content: { confirm: true } }));
    srv.sendLoggingMessage = (p) => {
      outcomes.push((p.data as { outcome: string }).outcome);
      return Promise.resolve();
    };
    const toolError = new Error("the branch was deleted, but the follow-up comment failed");
    const call = registerAndGet(
      srv,
      async () => {
        await appendFile(log, "torn\n");
        throw toolError;
      },
      { auditLog: log },
    );
    let thrown: unknown;
    await call({ branch: "acme/api" }).catch((e: unknown) => {
      thrown = e;
    });
    expect(thrown).toBeInstanceOf(Error);
    const { message } = thrown as Error;
    expect(message).toStartWith(
      "github_branch_delete failed: the branch was deleted, but the follow-up comment failed. " +
        "Recording that failure also failed: ",
    );
    expect(message).toContain("is not a chained entry");
    // The failure was attempted, and nothing landed after the line the tool left.
    expect(outcomes).toEqual(["requested", "accepted", "failed"]);
    expect((await readFile(log, "utf8")).trimEnd().split("\n").at(-1)).toBe("torn");
  });
});
