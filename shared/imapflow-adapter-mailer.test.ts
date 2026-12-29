/** The SMTP mailer, and the default clients with their network methods swapped out. */

import { describe, expect, it } from "bun:test";
import { ImapFlow } from "imapflow";
import { createTransport, type Transporter } from "nodemailer";
import Mail from "nodemailer/lib/mailer";
import { idFieldsSent, imapConfig, patched } from "../scripts/imap-fixtures.ts";
import {
  createImapFlowClient,
  createNodemailerMailer,
  type SmtpEndpointConfig,
  type SmtpTransportOptions,
} from "./imapflow-adapter.ts";

describe("createNodemailerMailer", () => {
  function makeFakeTransport(info: Record<string, unknown> = {}): {
    factory: TransportFactoryStub;
    options: SmtpTransportOptions[];
    sent: unknown[];
  } {
    const options: SmtpTransportOptions[] = [];
    const sent: unknown[] = [];
    return {
      options,
      sent,
      factory: (o: SmtpTransportOptions): Transporter => {
        options.push(o);
        return {
          sendMail: async (mail: unknown) => {
            sent.push(mail);
            return info;
          },
        } as unknown as Transporter;
      },
    };
  }
  type TransportFactoryStub = (o: SmtpTransportOptions) => Transporter;

  const smtpConfig: SmtpEndpointConfig = {
    host: "smtp.example.test",
    port: 465,
    user: "u@example.test",
    pass: "secret",
    secure: true,
  };

  it("builds the transport from the config and omits tls when unspecified", () => {
    const fake = makeFakeTransport();
    createNodemailerMailer(smtpConfig, fake.factory);
    expect(fake.options[0]).toEqual({
      host: "smtp.example.test",
      port: 465,
      secure: true,
      // Implicit TLS already encrypts the session, so STARTTLS is not demanded
      // on top of it.
      requireTLS: false,
      auth: { user: "u@example.test", pass: "secret" },
    });
  });

  it("REQUIRES STARTTLS whenever TLS is not implicit, without being asked", () => {
    // The gap this closes: `imap` computes `secure: port === 465`, so
    // IMAP_SMTP_PORT=587 gave `secure: false` with no requireTLS, and
    // nodemailer falls back to PLAINTEXT there when the server does not
    // advertise STARTTLS — sending the SMTP password in the clear.
    const fake = makeFakeTransport();
    createNodemailerMailer({ ...smtpConfig, port: 587, secure: false }, fake.factory);
    expect(fake.options[0]).toMatchObject({ secure: false, requireTLS: true });
  });

  it("offers no way to ask for a transport that may send in the clear", () => {
    // The guarantee is structural, not a default: `SmtpEndpointConfig` has no
    // `requireTLS` field, so there is no input that produces one.
    const fake = makeFakeTransport();
    createNodemailerMailer({ ...smtpConfig, secure: false }, fake.factory);
    expect(fake.options[0]?.requireTLS).toBe(true);
  });

  it("passes tls.rejectUnauthorized through, still demanding STARTTLS", () => {
    // The ProtonMail Bridge case: a self-signed certificate on loopback is not
    // a reason to accept an unencrypted session.
    const fake = makeFakeTransport();
    createNodemailerMailer(
      { ...smtpConfig, secure: false, rejectUnauthorized: false },
      fake.factory,
    );
    expect(fake.options[0]).toMatchObject({
      tls: { rejectUnauthorized: false },
      requireTLS: true,
    });
  });

  it("sends from the authenticated user and omits absent cc/bcc", async () => {
    const fake = makeFakeTransport({ messageId: "<id@x>", accepted: ["a@x"], rejected: [] });
    const out = await createNodemailerMailer(smtpConfig, fake.factory).send({
      to: "to@example.test",
      subject: "Subject",
      body: "Body",
    });
    expect(fake.sent[0]).toEqual({
      from: "u@example.test",
      to: "to@example.test",
      subject: "Subject",
      text: "Body",
    });
    expect(out).toEqual({ messageId: "<id@x>", accepted: ["a@x"], rejected: [] });
  });

  it("forwards cc and bcc when supplied", async () => {
    const fake = makeFakeTransport({});
    await createNodemailerMailer(smtpConfig, fake.factory).send({
      to: "to@example.test",
      subject: "s",
      body: "b",
      cc: "cc@example.test",
      bcc: "bcc@example.test",
    });
    expect(fake.sent[0]).toMatchObject({ cc: "cc@example.test", bcc: "bcc@example.test" });
  });

  it("normalises a response with no messageId or address lists", async () => {
    const fake = makeFakeTransport({});
    const out = await createNodemailerMailer(smtpConfig, fake.factory).send({
      to: "to@example.test",
      subject: "s",
      body: "b",
    });
    expect(out).toEqual({ messageId: null, accepted: [], rejected: [] });
  });

  it("sends nothing when the sign-in name is no address, and says what to change", async () => {
    const fake = makeFakeTransport();
    const mailer = createNodemailerMailer({ ...smtpConfig, user: "alice" }, fake.factory);
    await expect(mailer.send({ to: "to@example.test", subject: "s", body: "b" })).rejects.toThrow(
      "Mail is sent from the SMTP sign-in name, and that name is not an e-mail address.",
    );
    expect(fake.sent).toEqual([]);
  });

  it("reports a recipient that is no address instead of dropping it", async () => {
    // The real library, with a transport that builds the message and sends it nowhere.
    const mailer = createNodemailerMailer(
      smtpConfig,
      () => createTransport({ jsonTransport: true }) as unknown as Transporter,
    );
    const out = await mailer.send({ to: "to@example.test, broken", subject: "s", body: "b" });
    expect(out.rejected).toEqual(["broken"]);
  });

  it("stringifies nodemailer's address objects", async () => {
    const fake = makeFakeTransport({ accepted: [1, "b@x"], rejected: ["c@x"] });
    const out = await createNodemailerMailer(smtpConfig, fake.factory).send({
      to: "to@example.test",
      subject: "s",
      body: "b",
    });
    expect(out.accepted).toEqual(["1", "b@x"]);
    expect(out.rejected).toEqual(["c@x"]);
  });
});

/**
 * The DEFAULT factories — a real `ImapFlow`, a real nodemailer transport — rather than the fakes
 * above. Only their network methods are swapped, on the prototype, for the length of one test, so
 * the real constructors run against the real configuration and no socket is ever opened.
 */
describe("the default clients (network methods swapped out)", () => {
  const smtpTls: SmtpEndpointConfig = {
    host: "smtp.example.test",
    port: 465,
    user: "u@example.test",
    pass: "secret",
    secure: true,
  };

  it("the IMAP client constructs a real ImapFlow from its configuration", async () => {
    const seen: { options?: unknown; id?: string[]; locked: unknown[]; loggedOut: number } = {
      locked: [],
      loggedOut: 0,
    };
    await patched(
      ImapFlow.prototype,
      {
        async connect() {
          seen.options = this["options"];
          seen.id = await idFieldsSent(this);
        },
        async getMailboxLock(mailbox: unknown) {
          seen.locked.push(mailbox);
          return { release: (): undefined => undefined };
        },
        async status() {
          return { messages: 0 };
        },
        async logout() {
          seen.loggedOut += 1;
        },
      },
      async () => {
        const client = createImapFlowClient({ ...imapConfig, rejectUnauthorized: false });
        expect(await client.list({ mailbox: "Archive" })).toEqual([]);
      },
    );
    expect(seen.options).toEqual({
      host: "imap.example.test",
      port: 993,
      secure: true,
      auth: { user: "u@example.test", pass: "secret" },
      logger: false,
      tls: { rejectUnauthorized: false },
      clientInfo: { os: false },
    });
    // The library's name, not the user's operating system. A field added by a later version fails here.
    expect(seen.id).toEqual(["name", "version", "vendor", "support-url"]);
    expect(seen.locked).toEqual(["Archive"]);
    expect(seen.loggedOut).toBe(1);
  });

  /** Send one message through a REAL nodemailer transport; return the transport's options. */
  async function realTransportOptions(config: SmtpEndpointConfig): Promise<unknown> {
    let options: unknown;
    let mail: unknown;
    await patched(
      Mail.prototype,
      {
        async sendMail(message: unknown) {
          options = (this["transporter"] as { options: unknown }).options;
          mail = message;
          return { messageId: "<m1@example.test>", accepted: ["to@example.test"], rejected: [] };
        },
      },
      async () => {
        const out = await createNodemailerMailer(config).send({
          to: "to@example.test",
          subject: "s",
          body: "b",
        });
        expect(out).toEqual({
          messageId: "<m1@example.test>",
          accepted: ["to@example.test"],
          rejected: [],
        });
      },
    );
    expect(mail).toEqual({ from: config.user, to: "to@example.test", subject: "s", text: "b" });
    return options;
  }

  it("the SMTP mailer builds an implicit-TLS nodemailer transport when TLS is implicit", async () => {
    const options = (await realTransportOptions(smtpTls)) as Record<string, unknown>;
    expect(options).toMatchObject({
      host: "smtp.example.test",
      port: 465,
      secure: true,
      auth: { user: "u@example.test", pass: "secret" },
    });
    expect(options["requireTLS"]).toBeUndefined();
    expect(options["tls"]).toBeUndefined();
  });

  it("the SMTP mailer builds a STARTTLS-required transport otherwise, with its tls options", async () => {
    const options = await realTransportOptions({
      ...smtpTls,
      port: 587,
      secure: false,
      rejectUnauthorized: false,
    });
    expect(options).toMatchObject({
      port: 587,
      secure: false,
      requireTLS: true,
      tls: { rejectUnauthorized: false },
    });
  });
});
