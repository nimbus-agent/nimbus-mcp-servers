/** The tools `registerEmailConnectorTools` registers. */

import { describe, expect, test } from "bun:test";
import { fmtAddr } from "../scripts/imap-fixtures.ts";
import type { WriteToolRegistrar } from "./consent-kit.ts";
import {
  type EmailMessageMeta,
  type EmailReadClient,
  type EmailSendMailer,
  registerEmailConnectorTools,
} from "./imap-tool-kit.ts";

// ---------------------------------------------------------------------------
// registerEmailConnectorTools
// ---------------------------------------------------------------------------

type RecordedTool = {
  name: string;
  description: string;
  handler: (args: unknown) => Promise<{ content: Array<{ type: "text"; text: string }> }>;
};

function fakeServer(recorded: RecordedTool[]): { tool: (...args: never) => unknown } {
  return {
    tool: ((
      name: string,
      description: string,
      _shape: unknown,
      handler: RecordedTool["handler"],
    ) => {
      recorded.push({ name, description, handler });
    }) as unknown as (...args: never) => unknown,
  };
}

function stubMeta(uid: number): EmailMessageMeta {
  return {
    uid,
    mailbox: "INBOX",
    uidValidity: "1",
    envelope: { subject: `s${uid}`, from: [{ address: "a@b.com" }] },
    attachments: [],
    preview: `p${uid}`,
  };
}

describe("registerEmailConnectorTools", () => {
  function setup(prefix: string) {
    const recorded: RecordedTool[] = [];
    const calls: { list: number; get: number; search: number; send: number } = {
      list: 0,
      get: 0,
      search: 0,
      send: 0,
    };
    const client: EmailReadClient = {
      list: async () => {
        calls.list += 1;
        return [stubMeta(1)];
      },
      get: async (uid) => {
        calls.get += 1;
        return uid === 999 ? null : stubMeta(uid);
      },
      search: async () => {
        calls.search += 1;
        return [stubMeta(2)];
      },
    };
    const mailer: EmailSendMailer = {
      send: async () => {
        calls.send += 1;
        return { messageId: "<mid>", accepted: ["a@b.com"], rejected: [] };
      },
    };
    // The send tool now goes through the connector's write registrar. This stub records the
    // registration the same way `fakeServer` does, so the existing assertions about the four
    // tool names and their descriptions keep testing what they always did.
    const registerWriteTool = ((
      name: string,
      _cfg: unknown,
      description: string,
      _schema: unknown,
      handler: unknown,
    ) => {
      recorded.push({ name, description, handler } as (typeof recorded)[number]);
    }) as unknown as WriteToolRegistrar;

    registerEmailConnectorTools({
      server: fakeServer(recorded),
      registerWriteTool,
      toolPrefix: prefix,
      descriptions: { list: "L", get: "G", search: "Se", send: "Sd" },
      client,
      mailer,
      formatAddr: fmtAddr,
    });
    return { recorded, calls };
  }

  test("registers the 4 prefixed tools with the supplied descriptions", () => {
    const { recorded } = setup("imap");
    expect(recorded.map((r) => r.name)).toEqual([
      "imap_list",
      "imap_get",
      "imap_search",
      "imap_mail_send",
    ]);
    expect(recorded.map((r) => r.description)).toEqual(["L", "G", "Se", "Sd"]);
  });

  test("honours the toolPrefix", () => {
    const { recorded } = setup("protonmail");
    expect(recorded[0]!.name).toBe("protonmail_list");
    expect(recorded[3]!.name).toBe("protonmail_mail_send");
  });

  test("list handler calls client.list and wraps items", async () => {
    const { recorded, calls } = setup("imap");
    const res = await recorded[0]!.handler({});
    expect(calls.list).toBe(1);
    const body = JSON.parse(res.content[0]!.text) as { items: unknown[] };
    expect(body.items).toHaveLength(1);
  });

  test("get handler returns item:null when client.get returns null", async () => {
    const { recorded } = setup("imap");
    const res = await recorded[1]!.handler({ uid: 999 });
    expect(JSON.parse(res.content[0]!.text)).toEqual({ item: null });
  });

  test("search handler calls client.search and wraps matches", async () => {
    const { recorded, calls } = setup("imap");
    const res = await recorded[2]!.handler({ query: "x" });
    expect(calls.search).toBe(1);
    const body = JSON.parse(res.content[0]!.text) as { matches: unknown[] };
    expect(body.matches).toHaveLength(1);
  });

  test("send handler calls mailer.send and returns the result", async () => {
    const { recorded, calls } = setup("imap");
    const res = await recorded[3]!.handler({ to: "a@b.com", subject: "S", body: "B" });
    expect(calls.send).toBe(1);
    expect(JSON.parse(res.content[0]!.text)).toEqual({
      messageId: "<mid>",
      accepted: ["a@b.com"],
      rejected: [],
    });
  });

  test("handler throws on invalid args (zod message)", async () => {
    const { recorded } = setup("imap");
    await expect(recorded[0]!.handler({ limit: 0 })).rejects.toThrow();
    await expect(recorded[1]!.handler({ uid: 0 })).rejects.toThrow();
  });

  test("the send tool declares `<prefix>.mail.send` and hands the mailer outgoingMail(args)", async () => {
    const declared: { name: string; mutates: string }[] = [];
    const sent: unknown[] = [];
    let sendHandler: ((args: unknown) => Promise<unknown>) | undefined;
    const registerWriteTool = ((
      name: string,
      cfg: { mutates: string },
      _description: string,
      _schema: unknown,
      handler: (args: unknown) => Promise<unknown>,
    ) => {
      declared.push({ name, mutates: cfg.mutates });
      sendHandler = handler;
    }) as unknown as WriteToolRegistrar;
    registerEmailConnectorTools({
      server: fakeServer([]),
      registerWriteTool,
      toolPrefix: "protonmail",
      descriptions: { list: "L", get: "G", search: "Se", send: "Sd" },
      client: { list: async () => [], get: async () => null, search: async () => [] },
      mailer: {
        send: async (input) => {
          sent.push(input);
          return { messageId: null, accepted: [], rejected: [] };
        },
      },
      formatAddr: fmtAddr,
    });

    await sendHandler?.({ to: "a@b.com", subject: "S", body: "B", cc: "", bcc: "c@d.com" });

    expect(declared).toEqual([{ name: "protonmail_mail_send", mutates: "protonmail.mail.send" }]);
    expect(sent).toEqual([{ to: "a@b.com", subject: "S", body: "B", bcc: "c@d.com" }]);
  });

  test("list and search hand the client a mailbox only when one was given", async () => {
    const recorded: RecordedTool[] = [];
    const listed: unknown[] = [];
    const searched: unknown[] = [];
    registerEmailConnectorTools({
      server: fakeServer(recorded),
      registerWriteTool: (() => undefined) as unknown as WriteToolRegistrar,
      toolPrefix: "imap",
      descriptions: { list: "L", get: "G", search: "Se", send: "Sd" },
      client: {
        list: async (o) => {
          listed.push(o);
          return [];
        },
        get: async () => null,
        search: async (o) => {
          searched.push(o);
          return [];
        },
      },
      mailer: { send: async () => ({ messageId: null, accepted: [], rejected: [] }) },
      formatAddr: fmtAddr,
    });
    const [list, , search] = recorded;
    await list?.handler({});
    await list?.handler({ mailbox: "Archive", limit: 5 });
    await search?.handler({ query: "invoice" });
    await search?.handler({ query: "invoice", mailbox: "Sent", limit: 7 });
    // With no mailbox the key is absent, not present-and-undefined: the client picks its default.
    expect(listed).toEqual([{ limit: 50 }, { mailbox: "Archive", limit: 5 }]);
    expect(Object.hasOwn(listed[0] as object, "mailbox")).toBe(false);
    expect(searched).toEqual([
      { query: "invoice", limit: 50 },
      { query: "invoice", limit: 7, mailbox: "Sent" },
    ]);
    expect(Object.hasOwn(searched[0] as object, "mailbox")).toBe(false);
  });

  test("search refuses arguments its schema rejects, before searching", async () => {
    const { recorded, calls } = setup("imap");
    await expect(recorded[2]!.handler({ query: "" })).rejects.toThrow(
      /"query"[\s\S]*Too small: expected string to have >=1 characters/,
    );
    expect(calls.search).toBe(0);
  });
});
