import { describe, expect, it } from "bun:test";
import type { FetchMessageObject, ImapFlow } from "imapflow";
import { imapConfig } from "../scripts/imap-fixtures.ts";
import { PREVIEW_FETCH_BYTES } from "./imap-mail-core.ts";
import { createImapFlowClient, previewFetchQuery, toMessageMeta } from "./imapflow-adapter.ts";

/**
 * A recording stand-in for the imapflow client. The adapter's whole point is
 * that this seam exists: before the extraction the `new ImapFlow(...)` call sat
 * inline in each connector's entry point, so none of the logic below could be
 * reached without opening a socket.
 */
interface FakeCall {
  readonly op: string;
  readonly args: readonly unknown[];
}

function makeMessage(
  uid: number,
  subject: string,
  parts?: Map<string, Buffer>,
): FetchMessageObject {
  return {
    uid,
    envelope: {
      date: new Date("2026-01-02T03:04:05.000Z"),
      subject,
      messageId: `<${String(uid)}@example.test>`,
      from: [{ name: "Sender", address: "s@example.test" }],
      to: [{ address: "r@example.test" }],
      cc: [],
    },
    bodyStructure: { type: "text/plain", part: "1" },
    ...(parts === undefined ? {} : { bodyParts: parts }),
  } as unknown as FetchMessageObject;
}

interface FakeImapOptions {
  readonly messages?: readonly FetchMessageObject[];
  readonly total?: number;
  readonly searchUids?: number[] | false;
  readonly fetchOne?: FetchMessageObject | false;
  readonly mailbox?: false | { uidValidity: number };
  /** Make `fetchOne` reject, to drive the lock-release-on-failure path. */
  readonly fetchOneThrows?: boolean;
  /** Make `getMailboxLock` reject, to drive the connection-close-on-failure path. */
  readonly lockThrows?: boolean;
  /** Make `status` answer `false`, as imapflow does for a STATUS the server rejected. */
  readonly statusRejected?: boolean;
  /** Make `status` answer an object with no `messages` count. */
  readonly statusWithoutCount?: boolean;
  /**
   * Make `fetchOne` and `search` answer `undefined`, as imapflow does when it has
   * no mailbox selected — the connection closed after the lock was taken.
   */
  readonly noMailboxSelected?: boolean;
}

function makeFakeImap(opts: FakeImapOptions = {}): {
  factory: (options: unknown) => ImapFlow;
  calls: FakeCall[];
  constructedWith: unknown[];
  released: number;
  loggedOut: number;
} {
  const calls: FakeCall[] = [];
  const constructedWith: unknown[] = [];
  const state = { released: 0, loggedOut: 0 };
  const client = {
    mailbox: opts.mailbox ?? { uidValidity: 42 },
    connect: async (): Promise<void> => {
      calls.push({ op: "connect", args: [] });
    },
    logout: async (): Promise<void> => {
      state.loggedOut += 1;
    },
    getMailboxLock: async (mailbox: string) => {
      calls.push({ op: "getMailboxLock", args: [mailbox] });
      if (opts.lockThrows === true) {
        throw new Error("mailbox does not exist");
      }
      return {
        release: (): void => {
          state.released += 1;
        },
      };
    },
    status: async (mailbox: string, query: unknown) => {
      calls.push({ op: "status", args: [mailbox, query] });
      if (opts.statusWithoutCount === true) {
        return {};
      }
      return opts.statusRejected === true ? false : { messages: opts.total ?? 0 };
    },
    fetch: async function* (range: unknown, query: unknown, options?: unknown) {
      calls.push({ op: "fetch", args: [range, query, options] });
      for (const m of opts.messages ?? []) {
        yield m;
      }
    },
    fetchOne: async (range: unknown, query: unknown, options?: unknown) => {
      calls.push({ op: "fetchOne", args: [range, query, options] });
      if (opts.fetchOneThrows === true) {
        throw new Error("boom");
      }
      if (opts.noMailboxSelected === true) {
        return undefined;
      }
      return opts.fetchOne ?? false;
    },
    search: async (query: unknown, options?: unknown) => {
      calls.push({ op: "search", args: [query, options] });
      if (opts.noMailboxSelected === true) {
        return undefined;
      }
      return opts.searchUids ?? [];
    },
  };
  return {
    factory: (options: unknown): ImapFlow => {
      constructedWith.push(options);
      return client as unknown as ImapFlow;
    },
    calls,
    constructedWith,
    get released(): number {
      return state.released;
    },
    get loggedOut(): number {
      return state.loggedOut;
    },
  };
}

describe("previewFetchQuery", () => {
  it("requests headers, structure and only capped text parts — never a full body", () => {
    const q = previewFetchQuery();
    expect(q.envelope).toBe(true);
    expect(q.bodyStructure).toBe(true);
    expect(q.bodyParts).toEqual([
      { key: "1", start: 0, maxLength: PREVIEW_FETCH_BYTES },
      { key: "TEXT", start: 0, maxLength: PREVIEW_FETCH_BYTES },
    ]);
    // The security constraint the connectors document: no full-source request.
    expect(Object.keys(q)).not.toContain("source");
    expect(Object.keys(q)).not.toContain("bodyParts.0.full");
  });
});

describe("toMessageMeta", () => {
  it("maps envelope addresses and omits absent name/address fields", () => {
    const meta = toMessageMeta(makeMessage(7, "Hello"), "INBOX", "42");
    expect(meta.uid).toBe(7);
    expect(meta.mailbox).toBe("INBOX");
    expect(meta.uidValidity).toBe("42");
    expect(meta.envelope.subject).toBe("Hello");
    expect(meta.envelope.from).toEqual([{ name: "Sender", address: "s@example.test" }]);
    // `to` had no name — the key must be absent, not present-and-undefined.
    expect(meta.envelope.to?.[0]).toEqual({ address: "r@example.test" });
    expect(Object.hasOwn(meta.envelope.to?.[0] ?? {}, "name")).toBe(false);
  });

  it("returns an empty envelope when the message has none", () => {
    const msg = { uid: 1, bodyStructure: null } as unknown as FetchMessageObject;
    expect(toMessageMeta(msg, "INBOX", null).envelope).toEqual({});
  });

  it("maps absent envelope fields to null and empty address lists", () => {
    const msg = {
      uid: 2,
      envelope: { from: [{ name: "Only A Name" }] },
      bodyStructure: null,
    } as unknown as FetchMessageObject;
    expect(toMessageMeta(msg, "INBOX", null).envelope).toEqual({
      date: null,
      subject: null,
      messageId: null,
      // No address: the key is absent rather than present-and-undefined.
      from: [{ name: "Only A Name" }],
      to: [],
      cc: [],
    });
  });

  it("maps an envelope with no sender to an empty from list", () => {
    const msg = {
      uid: 3,
      envelope: { subject: "Undeliverable", to: [{ address: "me@example.test" }] },
      bodyStructure: null,
    } as unknown as FetchMessageObject;
    expect(toMessageMeta(msg, "INBOX", null).envelope).toEqual({
      date: null,
      subject: "Undeliverable",
      messageId: null,
      from: [],
      to: [{ address: "me@example.test" }],
      cc: [],
    });
  });

  it("extracts the capped preview from the fetched body parts", () => {
    const parts = new Map([["1", Buffer.from("line one\r\n\r\n\r\nline  two")]]);
    expect(toMessageMeta(makeMessage(1, "s", parts), "INBOX", null).preview).toBe(
      "line one\nline two",
    );
  });

  it("returns an empty preview when no body part was fetched", () => {
    expect(toMessageMeta(makeMessage(1, "s"), "INBOX", null).preview).toBe("");
  });
});

describe("createImapFlowClient", () => {
  it("passes host/port/secure/auth through and omits tls when unspecified", async () => {
    const fake = makeFakeImap();
    await createImapFlowClient(imapConfig, fake.factory).list({});
    expect(fake.constructedWith[0]).toEqual({
      host: "imap.example.test",
      port: 993,
      secure: true,
      auth: { user: "u@example.test", pass: "secret" },
      logger: false,
    });
  });

  it("passes tls.rejectUnauthorized through when set (the Bridge loopback case)", async () => {
    const fake = makeFakeImap();
    await createImapFlowClient(
      { ...imapConfig, secure: false, rejectUnauthorized: false },
      fake.factory,
    ).list({});
    expect(fake.constructedWith[0]).toMatchObject({
      secure: false,
      tls: { rejectUnauthorized: false },
    });
  });

  it("releases the mailbox lock and logs out even when the body throws", async () => {
    const throwing = makeFakeImap({ fetchOneThrows: true });
    await expect(createImapFlowClient(imapConfig, throwing.factory).get(1)).rejects.toThrow("boom");
    expect(throwing.released).toBe(1);
    expect(throwing.loggedOut).toBe(1);

    // And the non-throwing path still releases exactly once.
    const fake = makeFakeImap();
    await createImapFlowClient(imapConfig, fake.factory).list({});
    expect(fake.released).toBe(1);
    expect(fake.loggedOut).toBe(1);
  });

  it("closes the connection when the mailbox lock cannot be taken", async () => {
    // The client connects per call, so a lock failure that skipped `logout`
    // leaked one connected socket per failing call.
    const fake = makeFakeImap({ lockThrows: true });
    await expect(createImapFlowClient(imapConfig, fake.factory).list({})).rejects.toThrow(
      "mailbox does not exist",
    );
    expect(fake.loggedOut).toBe(1);
    expect(fake.released).toBe(0);
  });

  it("reports a null uidValidity when no mailbox is open", async () => {
    const fake = makeFakeImap({ mailbox: false, fetchOne: makeMessage(3, "x") });
    const meta = await createImapFlowClient(imapConfig, fake.factory).get(3);
    expect(meta?.uidValidity).toBeNull();
  });

  describe("list", () => {
    it("short-circuits without fetching when the mailbox is empty", async () => {
      const fake = makeFakeImap({ total: 0 });
      expect(await createImapFlowClient(imapConfig, fake.factory).list({})).toEqual([]);
      expect(fake.calls.map((c) => c.op)).not.toContain("fetch");
    });

    it("reads a STATUS the server rejected as an empty mailbox, without fetching", async () => {
      // imapflow answers `false` there. Its 2.x declarations made that visible;
      // the read is the one 1.x already produced at runtime. The fetch would
      // yield a message, so a missed `false` branch would not return [].
      const fake = makeFakeImap({ statusRejected: true, messages: [makeMessage(1, "a")] });
      expect(await createImapFlowClient(imapConfig, fake.factory).list({})).toEqual([]);
      expect(fake.calls.map((c) => c.op)).not.toContain("fetch");
    });

    it("reads a STATUS answer that carries no message count as an empty mailbox", async () => {
      const fake = makeFakeImap({ statusWithoutCount: true, messages: [makeMessage(1, "a")] });
      expect(await createImapFlowClient(imapConfig, fake.factory).list({})).toEqual([]);
      expect(fake.calls.map((c) => c.op)).not.toContain("fetch");
    });

    it("fetches the last `limit` messages and returns them most-recent first", async () => {
      const fake = makeFakeImap({
        total: 100,
        messages: [makeMessage(1, "old"), makeMessage(9, "new"), makeMessage(5, "mid")],
      });
      const out = await createImapFlowClient(imapConfig, fake.factory).list({ limit: 10 });
      expect(out.map((m) => m.uid)).toEqual([9, 5, 1]);
      const fetchCall = fake.calls.find((c) => c.op === "fetch");
      expect(fetchCall?.args[0]).toBe("91:100");
    });

    it("clamps the range start to 1 when the limit exceeds the message count", async () => {
      const fake = makeFakeImap({ total: 3, messages: [makeMessage(1, "a")] });
      await createImapFlowClient(imapConfig, fake.factory).list({ limit: 200 });
      expect(fake.calls.find((c) => c.op === "fetch")?.args[0]).toBe("1:3");
    });

    it("uses the configured default mailbox, and the caller's when given", async () => {
      const fake = makeFakeImap({ total: 1, messages: [makeMessage(1, "a")] });
      await createImapFlowClient({ ...imapConfig, defaultMailbox: "Archive" }, fake.factory).list(
        {},
      );
      expect(fake.calls.find((c) => c.op === "getMailboxLock")?.args[0]).toBe("Archive");

      const fake2 = makeFakeImap({ total: 1, messages: [makeMessage(1, "a")] });
      await createImapFlowClient(imapConfig, fake2.factory).list({ mailbox: "Sent" });
      expect(fake2.calls.find((c) => c.op === "getMailboxLock")?.args[0]).toBe("Sent");
      const listed = await createImapFlowClient(imapConfig, fake2.factory).list({});
      expect(listed[0]?.mailbox).toBe("INBOX");
    });
  });

  describe("get", () => {
    it("returns null when the uid does not exist", async () => {
      const fake = makeFakeImap({ fetchOne: false });
      expect(await createImapFlowClient(imapConfig, fake.factory).get(404)).toBeNull();
    });

    it("fails, rather than answering 'no such message', when no mailbox is selected", async () => {
      // A dropped connection is not an answer. Under imapflow 1.x this reached
      // toMessageMeta and failed as a TypeError; it must still fail.
      const fake = makeFakeImap({ noMailboxSelected: true });
      await expect(createImapFlowClient(imapConfig, fake.factory).get(7, "Sent")).rejects.toThrow(
        'mailbox "Sent" is no longer selected',
      );
      expect(fake.released).toBe(1);
      expect(fake.loggedOut).toBe(1);
    });

    it("fetches by uid and stamps the mailbox it was read from", async () => {
      const fake = makeFakeImap({ fetchOne: makeMessage(12, "hi") });
      const meta = await createImapFlowClient(imapConfig, fake.factory).get(12, "Sent");
      expect(meta?.uid).toBe(12);
      expect(meta?.mailbox).toBe("Sent");
      const call = fake.calls.find((c) => c.op === "fetchOne");
      expect(call?.args[0]).toBe("12");
      expect(call?.args[2]).toEqual({ uid: true });
    });
  });

  describe("search", () => {
    it("searches subject/from/to and returns [] when nothing matches", async () => {
      const fake = makeFakeImap({ searchUids: [] });
      expect(await createImapFlowClient(imapConfig, fake.factory).search({ query: "q" })).toEqual(
        [],
      );
      expect(fake.calls.find((c) => c.op === "search")?.args[0]).toEqual({
        or: [{ subject: "q" }, { from: "q" }, { to: "q" }],
      });
    });

    it("returns [] when the server refuses the search", async () => {
      const fake = makeFakeImap({ searchUids: false });
      expect(await createImapFlowClient(imapConfig, fake.factory).search({ query: "q" })).toEqual(
        [],
      );
    });

    it("fails, rather than answering 'no results', when no mailbox is selected", async () => {
      const fake = makeFakeImap({ noMailboxSelected: true });
      await expect(
        createImapFlowClient(imapConfig, fake.factory).search({ query: "q" }),
      ).rejects.toThrow('mailbox "INBOX" is no longer selected');
      expect(fake.calls.map((c) => c.op)).not.toContain("fetch");
      expect(fake.loggedOut).toBe(1);
    });

    it("takes the newest `limit` uids and fetches them descending", async () => {
      const fake = makeFakeImap({
        searchUids: [1, 2, 3, 4, 5],
        messages: [makeMessage(4, "d"), makeMessage(5, "e"), makeMessage(3, "c")],
      });
      const out = await createImapFlowClient(imapConfig, fake.factory).search({
        query: "q",
        limit: 3,
      });
      expect(fake.calls.find((c) => c.op === "fetch")?.args[0]).toEqual([5, 4, 3]);
      expect(out.map((m) => m.uid)).toEqual([5, 4, 3]);
    });
  });
});
