import { describe, expect, it } from "bun:test";
import { ImapFlow } from "imapflow";
import { DAVClient } from "tsdav";
import {
  type AppendCapableFlow,
  buildRfc822Message,
  createAppleCalDavClient,
  createAppleDraftAppender,
  createAppleImapClient,
  createAppleSmtpMailer,
  DRAFTS_MAILBOX,
  ICLOUD_CALDAV_BOOTSTRAP_URL,
  ICLOUD_IMAP_HOST,
  ICLOUD_IMAP_PORT,
  ICLOUD_SMTP_HOST,
  ICLOUD_SMTP_PORT,
} from "../src/adapters.ts";

describe("createAppleImapClient", () => {
  it("connects to iCloud IMAP over implicit TLS", async () => {
    const constructed: unknown[] = [];
    const flow = {
      mailbox: { uidValidity: 1 },
      connect: async (): Promise<void> => undefined,
      logout: async (): Promise<void> => undefined,
      getMailboxLock: async () => ({ release: (): undefined => undefined }),
      status: async () => ({ messages: 0 }),
      fetch: async function* () {
        // no messages
      },
      fetchOne: async () => false,
      search: async () => [],
    };
    const client = createAppleImapClient("me@icloud.test", "app-pw", (options) => {
      constructed.push(options);
      return flow as never;
    });
    expect(await client.list({})).toEqual([]);
    expect(constructed[0]).toEqual({
      host: ICLOUD_IMAP_HOST,
      port: ICLOUD_IMAP_PORT,
      secure: true,
      auth: { user: "me@icloud.test", pass: "app-pw" },
      logger: false,
    });
  });
});

describe("createAppleSmtpMailer", () => {
  it("uses STARTTLS on 587 and refuses a plaintext fallback", () => {
    const options: unknown[] = [];
    createAppleSmtpMailer("me@icloud.test", "app-pw", (o) => {
      options.push(o);
      return { sendMail: async () => ({}) } as never;
    });
    expect(options[0]).toEqual({
      host: ICLOUD_SMTP_HOST,
      port: ICLOUD_SMTP_PORT,
      secure: false,
      // Without this nodemailer would fall back to plaintext if the server
      // failed to advertise STARTTLS, putting the app password on the wire.
      requireTLS: true,
      auth: { user: "me@icloud.test", pass: "app-pw" },
    });
  });

  it("pins the sender to the authenticated address", async () => {
    const sent: { from?: string }[] = [];
    const mailer = createAppleSmtpMailer(
      "me@icloud.test",
      "app-pw",
      () =>
        ({
          sendMail: async (mail: { from?: string }) => {
            sent.push(mail);
            return {};
          },
        }) as never,
    );
    await mailer.send({ to: "you@example.test", subject: "s", body: "b" });
    expect(sent[0]?.from).toBe("me@icloud.test");
  });
});

describe("buildRfc822Message", () => {
  it("pins From, uses CRLF, and base64-encodes the body", () => {
    const raw = buildRfc822Message("me@icloud.test", {
      to: "you@example.test",
      subject: "Hi",
      body: "héllo",
    });
    expect(raw.startsWith("From: me@icloud.test\r\nTo: you@example.test\r\n")).toBe(true);
    expect(raw).toContain("Content-Transfer-Encoding: base64");
    const body = raw.split("\r\n\r\n")[1] ?? "";
    expect(Buffer.from(body, "base64").toString("utf8")).toBe("héllo");
  });

  it("includes Cc and Bcc only when non-empty", () => {
    const base = { to: "you@example.test", subject: "s", body: "b" };
    expect(buildRfc822Message("me@icloud.test", { ...base, cc: "", bcc: "" })).not.toContain("Cc:");
    const withBoth = buildRfc822Message("me@icloud.test", {
      ...base,
      cc: "c@example.test",
      bcc: "b@example.test",
    });
    expect(withBoth).toContain("Cc: c@example.test");
    expect(withBoth).toContain("Bcc: b@example.test");
  });

  it("wraps the base64 payload at 76 characters, per RFC 2045", () => {
    const raw = buildRfc822Message("me@icloud.test", {
      to: "you@example.test",
      subject: "s",
      body: "x".repeat(500),
    });
    const body = raw.split("\r\n\r\n")[1] ?? "";
    for (const line of body.split("\r\n")) {
      expect(line.length).toBeLessThanOrEqual(76);
    }
    expect(Buffer.from(body.replaceAll("\r\n", ""), "base64").toString("utf8")).toBe(
      "x".repeat(500),
    );
  });
});

describe("createAppleDraftAppender", () => {
  function fakeFlow(appendResult: unknown): {
    flow: AppendCapableFlow;
    calls: { mailbox: string; flags: string[]; content: string }[];
    closed: number;
  } {
    const calls: { mailbox: string; flags: string[]; content: string }[] = [];
    const state = { closed: 0 };
    return {
      calls,
      get closed(): number {
        return state.closed;
      },
      flow: {
        connect: async (): Promise<void> => undefined,
        logout: async (): Promise<void> => {
          state.closed += 1;
        },
        append: async (mailbox: string, content: Buffer, flags: string[]) => {
          calls.push({ mailbox, flags, content: content.toString("utf8") });
          return appendResult;
        },
      },
    };
  }

  it("APPENDs a \\Draft-flagged message to the Drafts mailbox", async () => {
    const fake = fakeFlow({ uid: 12 });
    const appender = createAppleDraftAppender("me@icloud.test", "pw", () => fake.flow);
    expect(await appender.appendDraft({ to: "you@example.test", subject: "s", body: "b" })).toEqual(
      { uid: 12, mailbox: DRAFTS_MAILBOX },
    );
    expect(fake.calls[0]?.mailbox).toBe(DRAFTS_MAILBOX);
    expect(fake.calls[0]?.flags).toEqual(["\\Draft"]);
    expect(fake.calls[0]?.content).toContain("From: me@icloud.test");
  });

  it("reports a null uid when the server supports neither APPENDUID nor UIDPLUS", async () => {
    const fake = fakeFlow(undefined);
    const appender = createAppleDraftAppender("me@icloud.test", "pw", () => fake.flow);
    expect(
      (await appender.appendDraft({ to: "you@example.test", subject: "s", body: "b" })).uid,
    ).toBeNull();
  });

  it("logs out even when the APPEND fails", async () => {
    const fake = fakeFlow(undefined);
    const failing: AppendCapableFlow = {
      ...fake.flow,
      append: (): Promise<never> => Promise.reject(new Error("APPEND rejected")),
    };
    const appender = createAppleDraftAppender("me@icloud.test", "pw", () => failing);
    await expect(
      appender.appendDraft({ to: "you@example.test", subject: "s", body: "b" }),
    ).rejects.toThrow("APPEND rejected");
    expect(fake.closed).toBe(1);
  });
});

/**
 * The PRODUCTION factories — a real `ImapFlow` and a real tsdav `DAVClient` — rather than the
 * injected fakes above. Their network methods are swapped on the prototype for the length of one
 * test, so the real constructor runs against the real config and no socket is ever opened.
 */
describe("the default client factories", () => {
  type Method = (this: Record<string, unknown>, ...args: unknown[]) => Promise<unknown>;

  /** Replace `names` on `proto` with `impl`, run `fn`, and put the originals back. */
  async function patched(
    proto: object,
    impl: Record<string, Method>,
    fn: () => Promise<void>,
  ): Promise<void> {
    const target = proto as Record<string, unknown>;
    const saved = new Map(Object.keys(impl).map((name) => [name, target[name]]));
    Object.assign(target, impl);
    try {
      await fn();
    } finally {
      for (const [name, original] of saved) target[name] = original;
    }
  }

  it("the draft appender drives a real ImapFlow for iCloud over implicit TLS", async () => {
    const seen: { options?: unknown; appended?: unknown[]; loggedOut: number } = { loggedOut: 0 };
    await patched(
      ImapFlow.prototype,
      {
        async connect() {
          seen.options = this["options"];
        },
        async append(...args: unknown[]) {
          seen.appended = args;
          return { uid: 7 };
        },
        async logout() {
          seen.loggedOut += 1;
        },
      },
      async () => {
        const appender = createAppleDraftAppender("me@icloud.test", "app-pw");
        expect(
          await appender.appendDraft({ to: "you@example.test", subject: "s", body: "b" }),
        ).toEqual({ uid: 7, mailbox: DRAFTS_MAILBOX });
      },
    );
    expect(seen.options).toEqual({
      host: ICLOUD_IMAP_HOST,
      port: ICLOUD_IMAP_PORT,
      secure: true,
      auth: { user: "me@icloud.test", pass: "app-pw" },
      logger: false,
    });
    expect(seen.appended?.[0]).toBe(DRAFTS_MAILBOX);
    expect(seen.appended?.[2]).toEqual(["\\Draft"]);
    expect(seen.loggedOut).toBe(1);
  });

  it("the CalDAV client logs a real DAVClient in at the iCloud bootstrap host", async () => {
    const seen: Record<string, unknown> = {};
    await patched(
      DAVClient.prototype,
      {
        async login() {
          Object.assign(seen, {
            serverUrl: this["serverUrl"],
            credentials: this["credentials"],
            authMethod: this["authMethod"],
            accountType: this["accountType"],
          });
        },
      },
      async () => {
        await createAppleCalDavClient("me@icloud.test", "app-pw").login();
      },
    );
    expect(seen).toEqual({
      serverUrl: ICLOUD_CALDAV_BOOTSTRAP_URL,
      credentials: { username: "me@icloud.test", password: "app-pw" },
      authMethod: "Basic",
      accountType: "caldav",
    });
  });
});
