/**
 * The standalone consent flow for a client of revision 2026-07-28, at the wire.
 *
 * `consent-kit.test.ts` drives the kit through a client that opens with `initialize`. Here a
 * client of revision 2026-07-28 is scripted message by message, because what matters in that era
 * is what the SERVER does with a retry it did not write: the sealed request state travels through
 * the client, and the protocol says to treat it as attacker-controlled.
 */

import { describe, expect, test } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";

import {
  ACCEPT,
  ARGS,
  ask,
  kit,
  modernClient,
  ok,
  type Reply,
  realNow,
  TOOL,
  textOf,
  useStandaloneKit,
} from "../scripts/consent-kit-wire-fixtures.ts";
import { verifyAuditChain } from "./audit-chain.ts";
import { CONSENT_TTL_MS, MAX_PENDING_CONSENTS } from "./consent-kit.ts";

useStandaloneKit();

/**
 * For the cases that open every prompt slot. Each prompt appends to the audit log under its file
 * lock, so how long they take is the disk's speed, which on a loaded machine is far from the
 * runner's default limit.
 */
const FILLING_TIMEOUT_MS = 120_000;

describe("a 2026-07-28 client", () => {
  test("is asked with input_required and a sealed state, and nothing has run", async () => {
    const k = await kit();
    const client = modernClient(k.server);
    const { reply, state } = await ask(client);
    expect(reply.result?.["resultType"]).toBe("input_required");
    const question = ((reply.result?.["inputRequests"] ?? {}) as Record<string, Reply>)["confirm"];
    expect(question?.method).toBe("elicitation/create");
    expect(question?.params?.["mode"]).toBe("form");
    // The prompt carries the VERBATIM operation and parameters, never a digest.
    expect(question?.params?.["message"]).toContain("repo.branch.delete");
    expect(question?.params?.["message"]).toContain("acme/api");
    // base64url body, a dot, base64url MAC. It holds a nonce and nothing about the write.
    expect(state).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/);
    const body = Buffer.from(state.split(".")[0] ?? "", "base64url").toString("utf8");
    expect(body).not.toContain("acme/api");
    expect(k.ran()).toBe(0);
    expect(await k.audit()).toEqual(["requested"]);
    // Nothing but the answer was sent: the modern era has no server-to-client request.
    expect(client.sent).toHaveLength(1);
  });

  test("the retry with an accept runs the write once, and the log reads requested, accepted, executed", async () => {
    const k = await kit();
    const client = modernClient(k.server);
    const { state } = await ask(client);
    const done = await client.call(ARGS, {
      inputResponses: { confirm: ACCEPT },
      requestState: state,
    });
    expect(done.result?.["resultType"]).toBe("complete");
    expect(done.result?.["isError"]).toBeUndefined();
    expect(k.ran()).toBe(1);
    expect(await k.audit()).toEqual(["requested", "accepted", "executed"]);
    expect(await verifyAuditChain(k.log)).toMatchObject({ ok: true });
  });

  test.each([
    ["decline", { action: "decline" }],
    ["cancel", { action: "cancel" }],
    ["accept without the form's own yes", { action: "accept", content: { confirm: false } }],
    ["accept with no content", { action: "accept" }],
    ["an answer under another key", undefined],
  ])("%s writes nothing and is recorded as declined", async (_name, answer) => {
    const k = await kit();
    const client = modernClient(k.server);
    const { state } = await ask(client);
    const done = await client.call(ARGS, {
      inputResponses: answer === undefined ? { other: ACCEPT } : { confirm: answer },
      requestState: state,
    });
    expect(textOf(done)).toContain("not approved");
    expect(k.ran()).toBe(0);
    expect(await k.audit()).toEqual(["requested", "declined"]);
  });

  test("a state that does not open is a protocol error that writes nothing and RECORDS nothing", async () => {
    const k = await kit();
    const client = modernClient(k.server);
    const { state } = await ask(client);
    const [body = "", mac = ""] = state.split(".");
    const flipped = `${body}.${mac.startsWith("A") ? "B" : "A"}${mac.slice(1)}`;
    const forgedBody = Buffer.from(
      Buffer.from(body, "base64url").toString("utf8").replace('"stdio"', '"other"'),
    ).toString("base64url");
    const answers = { inputResponses: { confirm: ACCEPT } };
    const refusals = [
      // A changed MAC, a changed body, and something that is not a state at all.
      await client.call(ARGS, { ...answers, requestState: flipped }),
      await client.call(ARGS, { ...answers, requestState: `${forgedBody}.${mac}` }),
      await client.call(ARGS, { ...answers, requestState: "not-a-state" }),
      // The right state, presented with OTHER arguments: approval of one write is not approval of
      // another, even one that is itself in scope.
      await client.call({ branch: "acme/web" }, { ...answers, requestState: state }),
      // Half a retry: a state with no answer, and an answer with no state.
      await client.call(ARGS, { requestState: state }),
      await client.call(ARGS, answers),
    ];
    for (const refusal of refusals) {
      expect(refusal.error?.code).toBe(-32602);
      // The reason is for the server's logs, never for the client.
      expect(refusal.error?.message).toBe("Invalid request state");
    }
    expect(k.ran()).toBe(0);
    expect(await k.audit()).toEqual(["requested"]);
    // None of them used the prompt up: the honest retry still works.
    await client.call(ARGS, { ...answers, requestState: state });
    expect(k.ran()).toBe(1);
  });

  test("a consent is single use: the same state again is refused, and records nothing", async () => {
    const k = await kit();
    const client = modernClient(k.server);
    const { state } = await ask(client);
    const retry = { inputResponses: { confirm: ACCEPT }, requestState: state };
    await client.call(ARGS, retry);
    const again = await client.call(ARGS, retry);
    expect(again.error?.code).toBe(-32602);
    expect(k.ran()).toBe(1);
    expect(await k.audit()).toEqual(["requested", "accepted", "executed"]);
  });

  test("a DECLINED consent cannot be answered again with a yes", async () => {
    const k = await kit();
    const client = modernClient(k.server);
    const { state } = await ask(client);
    await client.call(ARGS, {
      inputResponses: { confirm: { action: "decline" } },
      requestState: state,
    });
    const second = await client.call(ARGS, {
      inputResponses: { confirm: ACCEPT },
      requestState: state,
    });
    expect(second.error?.code).toBe(-32602);
    expect(k.ran()).toBe(0);
  });

  test("two retries of one state in flight together run the write once", async () => {
    const k = await kit();
    const client = modernClient(k.server);
    const { state } = await ask(client);
    const retry = { inputResponses: { confirm: ACCEPT }, requestState: state };
    const [a, b] = await Promise.all([client.call(ARGS, retry), client.call(ARGS, retry)]);
    expect([a.error?.code, b.error?.code].filter((c) => c === -32602)).toHaveLength(1);
    expect(k.ran()).toBe(1);
    expect(await verifyAuditChain(k.log)).toMatchObject({ ok: true });
  });

  test("a state expires: at its lifetime it no longer opens, and the write does not run", async () => {
    const k = await kit();
    const client = modernClient(k.server);
    const issued = realNow();
    Date.now = () => issued;
    const { state } = await ask(client);
    const retry = { inputResponses: { confirm: ACCEPT }, requestState: state };
    Date.now = () => issued + CONSENT_TTL_MS;
    expect((await client.call(ARGS, retry)).error?.code).toBe(-32602);
    expect(k.ran()).toBe(0);
  });

  test("a state another process sealed does not open here", async () => {
    const first = await kit();
    const { state } = await ask(modernClient(first.server));
    // A second registrar has its own key, as a restarted connector does.
    const second = await kit();
    const refused = await modernClient(second.server).call(ARGS, {
      inputResponses: { confirm: ACCEPT },
      requestState: state,
    });
    expect(refused.error?.code).toBe(-32602);
    expect(second.ran()).toBe(0);
    expect(await second.audit()).toEqual([]);
  });

  test("a client that cannot prompt is not listed the write, and a call is refused and recorded", async () => {
    const k = await kit();
    const mute = modernClient(k.server, {});
    expect(await mute.list()).toEqual(["github_commit_prepare"]);
    expect(await modernClient(k.server).list()).toEqual([TOOL, "github_commit_prepare"]);
    const refused = await mute.call(ARGS);
    // Reached the handler: a recorded refusal, never "unknown tool" and never a prompt.
    expect(refused.error).toBeUndefined();
    expect(textOf(refused)).toContain("this client cannot ask a person to approve a write");
    expect(refused.result?.["resultType"]).toBe("complete");
    expect(k.ran()).toBe(0);
    expect(await k.audit()).toEqual(["refused:client cannot prompt"]);
    // A prepare tool prompts no one, so it is listed to this client and runs for it.
    expect(textOf(await mute.call(ARGS, {}, "github_commit_prepare"))).toContain("{}");
  });

  test("an out-of-scope write is refused before any question, with no state issued", async () => {
    const k = await kit();
    const refused = await modernClient(k.server).call({ branch: "acme/secret" });
    expect(refused.result?.["resultType"]).toBe("complete");
    expect(refused.result?.["requestState"]).toBeUndefined();
    expect(textOf(refused)).toContain("out of scope: repo:acme/secret");
    expect(await k.audit()).toEqual(["refused:out of scope"]);
  });

  test("a spent budget unlists the write; a call is refused by the handler, and the prepare stays", async () => {
    const k = await kit({ budget: 1 });
    const client = modernClient(k.server);
    const { state } = await ask(client);
    await client.call(ARGS, { inputResponses: { confirm: ACCEPT }, requestState: state });
    expect(await client.list()).toEqual(["github_commit_prepare"]);
    const refused = await client.call(ARGS);
    expect(refused.error).toBeUndefined();
    expect(textOf(refused)).toContain("write budget exhausted for this session");
    expect(await k.audit()).toEqual([
      "requested",
      "accepted",
      "executed",
      "refused:budget exhausted",
    ]);
  });

  test("two approvals under a budget of one: the second is refused AFTER approval, and says so", async () => {
    const k = await kit({ budget: 1 });
    const client = modernClient(k.server);
    const one = await ask(client);
    const two = await ask(client);
    const accept = (state: string) =>
      client.call(ARGS, { inputResponses: { confirm: ACCEPT }, requestState: state });
    await accept(two.state);
    const loser = await accept(one.state);
    expect(loser.error).toBeUndefined();
    expect(textOf(loser)).toContain("write budget exhausted for this session");
    expect(k.ran()).toBe(1);
    expect(await k.audit()).toEqual([
      "requested",
      "requested",
      "accepted",
      "executed",
      "accepted",
      "refused:budget exhausted after approval",
    ]);
  });

  test(
    "a full set of open prompts refuses a new one, drops none, and frees itself at expiry",
    async () => {
      const k = await kit({ budget: 1000 });
      const client = modernClient(k.server);
      const issued = realNow();
      Date.now = () => issued;
      const first = await ask(client);
      for (let i = 1; i < MAX_PENDING_CONSENTS; i += 1) await ask(client);
      const over = await client.call(ARGS);
      expect(textOf(over)).toContain("too many approvals are pending");
      expect(over.result?.["requestState"]).toBeUndefined();
      // The oldest prompt was not dropped to make room: its answer still counts.
      await client.call(ARGS, { inputResponses: { confirm: ACCEPT }, requestState: first.state });
      expect(k.ran()).toBe(1);
      // Once the rest have expired, the next call records each as declined and asks again.
      Date.now = () => issued + CONSENT_TTL_MS;
      expect((await ask(client)).state).not.toBe(first.state);
      const audit = await k.audit();
      expect(audit.filter((a) => a === "declined:expired unanswered")).toHaveLength(
        MAX_PENDING_CONSENTS - 1,
      );
      expect(audit.filter((a) => a === "refused:too many approvals pending")).toHaveLength(1);
      expect(await verifyAuditChain(k.log)).toMatchObject({ ok: true });
    },
    FILLING_TIMEOUT_MS,
  );

  test(
    "calls in flight together cannot open more prompts than the cap",
    async () => {
      const k = await kit({ budget: 1000 });
      const client = modernClient(k.server);
      for (let i = 0; i < MAX_PENDING_CONSENTS - 1; i += 1) await ask(client);
      // One slot left, and three calls arrive before any of them has finished its record.
      const replies = await Promise.all([client.call(ARGS), client.call(ARGS), client.call(ARGS)]);
      expect(replies.filter((r) => r.result?.["resultType"] === "input_required")).toHaveLength(1);
      expect(
        replies.filter((r) => textOf(r).includes("too many approvals are pending")),
      ).toHaveLength(2);
    },
    FILLING_TIMEOUT_MS,
  );

  test(
    "a write whose first record cannot be written is not asked about and holds no slot",
    async () => {
      const k = await kit({ budget: 1000 });
      const client = modernClient(k.server);
      for (let i = 0; i < MAX_PENDING_CONSENTS - 1; i += 1) await ask(client);
      // The log's directory is gone, so `requested` cannot land.
      await rm(join(k.log, ".."), { recursive: true, force: true });
      const failed = await client.call(ARGS);
      expect(failed.result?.["isError"]).toBe(true);
      expect(failed.result?.["requestState"]).toBeUndefined();
      // The slot it took was given back: with the directory restored, the last slot is still free.
      await mkdir(join(k.log, ".."), { recursive: true });
      expect((await client.call(ARGS)).result?.["resultType"]).toBe("input_required");
    },
    FILLING_TIMEOUT_MS,
  );

  test("a state and its open prompt expire at the same instant", async () => {
    const k = await kit();
    const client = modernClient(k.server);
    const issued = realNow();
    // The clock moves while the first call is recording: the state must still expire with the
    // prompt, measured from the one reading the call took.
    let reads = 0;
    Date.now = () => {
      reads += 1;
      return issued + (reads > 1 ? 4_000 : 0);
    };
    const { state } = await ask(client);
    const body = JSON.parse(
      Buffer.from(state.split(".")[0] ?? "", "base64url").toString("utf8"),
    ) as { e: number };
    expect(body.e).toBe(issued + CONSENT_TTL_MS);
  });

  test("a budget that starts at zero lists no write tool, and a call is refused", async () => {
    const k = await kit({ budget: 0 });
    const client = modernClient(k.server);
    expect(await client.list()).toEqual(["github_commit_prepare"]);
    const spent = await client.call(ARGS);
    expect(textOf(spent)).toContain("write budget exhausted for this session");
    expect(spent.result?.["isError"]).toBe(true);
    expect(await k.audit()).toEqual(["refused:budget exhausted"]);
  });

  test("the tool's own failure text reaches the client, and so does a failed record of a write that ran", async () => {
    const failing = await kit({ handler: () => Promise.reject(new Error("GitHub API 404")) });
    const a = modernClient(failing.server);
    const one = await ask(a);
    const failed = await a.call(ARGS, {
      inputResponses: { confirm: ACCEPT },
      requestState: one.state,
    });
    expect(failed.result?.["isError"]).toBe(true);
    expect(textOf(failed)).toContain("GitHub API 404");
    expect(await failing.audit()).toEqual(["requested", "accepted", "failed"]);

    // The write runs, then the log's directory is gone: the answer must say the write RAN.
    let dir = "";
    const ranThenLost = await kit({
      handler: async () => {
        await rm(dir, { recursive: true, force: true });
        return ok();
      },
    });
    dir = join(ranThenLost.log, "..");
    const b = modernClient(ranThenLost.server);
    const two = await ask(b);
    const lost = await b.call(ARGS, {
      inputResponses: { confirm: ACCEPT },
      requestState: two.state,
    });
    expect(lost.result?.["isError"]).toBe(true);
    expect(textOf(lost)).toContain(`${TOOL} ran, but recording that it ran failed`);
  });

  test("arguments the tool's schema rejects are a tool error naming the tool, and reach nothing", async () => {
    const k = await kit();
    const refused = await modernClient(k.server).call({ branch: 7 });
    expect(refused.result?.["isError"]).toBe(true);
    expect(textOf(refused)).toContain(`Invalid arguments for tool ${TOOL}`);
    expect(await k.audit()).toEqual([]);
  });
});
