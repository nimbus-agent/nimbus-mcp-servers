import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  type CapturedTools,
  type FetchStub,
  type RecordedRequest,
  type StubReply,
  stubFetch,
  withEnv,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { OUTLOOK_TOOL_NAMES } from "../src/tools.ts";
import { GRAPH, register } from "./tools-fixtures.ts";

const NEXT = `${GRAPH}/me/somewhere?$skiptoken=abc`;

let tools: CapturedTools;
let http: FetchStub | undefined;

function serve(reply: StubReply | ((req: RecordedRequest) => StubReply | undefined)): FetchStub {
  http?.restore();
  http = stubFetch(reply);
  return http;
}

/** Call a tool with the access token set, and return the one request it made. */
async function only(name: string, args: Record<string, unknown>): Promise<RecordedRequest> {
  const stub = http ?? serve('{"value":[]}');
  await withEnv({ MICROSOFT_OAUTH_ACCESS_TOKEN: "graph-token" }, async () => {
    await tools.call(name, args);
  });
  return stub.only;
}

beforeEach(async () => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
  tools = await register(undefined);
});

afterEach(() => {
  http?.restore();
  http = undefined;
  resetConnectorModeForTests();
});

describe("outlook tool registration", () => {
  it("registers every tool, in OUTLOOK_TOOL_NAMES order, when no scopes are declared", () => {
    expect(tools.registrationOrder()).toEqual([...OUTLOOK_TOOL_NAMES]);
  });

  it("registers only what the granted Microsoft scopes allow", async () => {
    const calendarReader = await register("Calendars.Read offline_access");
    expect(calendarReader.registrationOrder()).toEqual([
      "outlook_calendar_list",
      "outlook_calendar_get",
    ]);
    const mailer = await register("Mail.ReadWrite Mail.Send");
    expect(mailer.registrationOrder()).toEqual([
      "outlook_mail_folders",
      "outlook_mail_list",
      "outlook_mail_read",
      "outlook_mail_send",
      "outlook_draft_create",
    ]);
    // Mail.Send alone cannot write a draft into the mailbox, so the tool is not offered.
    expect((await register("Mail.Send")).registrationOrder()).toEqual(["outlook_mail_send"]);
    expect((await register("Mail.Read Mail.Send")).registrationOrder()).not.toContain(
      "outlook_draft_create",
    );
  });
});

describe("outlook read tools", () => {
  it("mail_folders lists 50 by default with the bearer token", async () => {
    const req = await only("outlook_mail_folders", {});
    expect(req.url).toBe(`${GRAPH}/me/mailFolders?$top=50`);
    expect(req.headers["authorization"]).toBe("Bearer graph-token");
  });

  it("mail_folders honours top", async () => {
    expect((await only("outlook_mail_folders", { top: 7 })).url).toBe(
      `${GRAPH}/me/mailFolders?$top=7`,
    );
  });

  it("every paginated list follows nextLink verbatim", async () => {
    for (const [name, args] of [
      ["outlook_mail_folders", { nextLink: NEXT }],
      ["outlook_mail_list", { nextLink: NEXT, folderId: "ignored" }],
      ["outlook_calendar_list", { nextLink: NEXT, startDateTime: "a", endDateTime: "b" }],
      ["outlook_contact_list", { nextLink: NEXT, top: 3 }],
    ] as const) {
      serve('{"value":[]}');
      expect((await only(name, args)).url).toBe(NEXT);
    }
  });

  it("mail_list reads the inbox, 25 at a time, selecting only metadata", async () => {
    const url = new URL((await only("outlook_mail_list", {})).url);
    expect(`${url.origin}${url.pathname}`).toBe(`${GRAPH}/me/mailFolders/inbox/messages`);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      $top: "25",
      $skip: "0",
      $select:
        "id,subject,bodyPreview,receivedDateTime,lastModifiedDateTime,hasAttachments,webLink",
    });
  });

  it("mail_list encodes the folder id and passes top, skip and filter", async () => {
    const url = new URL(
      (
        await only("outlook_mail_list", {
          folderId: "Archive/2026",
          top: 5,
          skip: 10,
          filter: "isRead eq false",
        })
      ).url,
    );
    expect(url.pathname).toBe("/v1.0/me/mailFolders/Archive%2F2026/messages");
    expect(url.searchParams.get("$top")).toBe("5");
    expect(url.searchParams.get("$skip")).toBe("10");
    expect(url.searchParams.get("$filter")).toBe("isRead eq false");
  });

  it("mail_read expands attachments of one encoded message id", async () => {
    expect((await only("outlook_mail_read", { messageId: "AAMk/1=" })).url).toBe(
      `${GRAPH}/me/messages/AAMk%2F1%3D?$expand=attachments`,
    );
  });

  it("calendar_list encodes the window and defaults top to 50", async () => {
    expect(
      (
        await only("outlook_calendar_list", {
          startDateTime: "2026-10-01T00:00:00+02:00",
          endDateTime: "2026-10-08T00:00:00+02:00",
        })
      ).url,
    ).toBe(
      `${GRAPH}/me/calendarView?startDateTime=2026-10-01T00%3A00%3A00%2B02%3A00&endDateTime=2026-10-08T00%3A00%3A00%2B02%3A00&$top=50`,
    );
  });

  it("calendar_get and contact_get address one encoded id", async () => {
    expect((await only("outlook_calendar_get", { eventId: "ev/1" })).url).toBe(
      `${GRAPH}/me/events/ev%2F1`,
    );
    serve('{"id":"c"}');
    expect((await only("outlook_contact_get", { contactId: "c 1" })).url).toBe(
      `${GRAPH}/me/contacts/c%201`,
    );
  });

  it("contact_list pages with top and skip", async () => {
    expect((await only("outlook_contact_list", {})).url).toBe(
      `${GRAPH}/me/contacts?$top=50&$skip=0`,
    );
    serve('{"value":[]}');
    expect((await only("outlook_contact_list", { top: 20, skip: 40 })).url).toBe(
      `${GRAPH}/me/contacts?$top=20&$skip=40`,
    );
  });

  it("a read refuses without the access token, before any request", async () => {
    const stub = serve("{}");
    await withEnv({ MICROSOFT_OAUTH_ACCESS_TOKEN: undefined }, async () => {
      await expect(tools.call("outlook_mail_folders", {})).rejects.toThrow(
        "MICROSOFT_OAUTH_ACCESS_TOKEN is not set",
      );
    });
    expect(stub.calls).toEqual([]);
  });
});

describe("outlook_mail_send", () => {
  async function send(args: Record<string, unknown>): Promise<RecordedRequest> {
    serve({ status: 202, body: "" });
    return only("outlook_mail_send", args);
  }

  it("POSTs a plain-text message to the listed recipients and saves it to Sent", async () => {
    const req = await send({ to: "ana@example.com, ,bo@example.com ", subject: "Hi", body: "Hey" });
    expect(req.method).toBe("POST");
    expect(req.url).toBe(`${GRAPH}/me/sendMail`);
    expect(req.headers["content-type"]).toBe("application/json");
    expect(JSON.parse(req.body ?? "null")).toEqual({
      message: {
        subject: "Hi",
        body: { contentType: "Text", content: "Hey" },
        toRecipients: [
          { emailAddress: { address: "ana@example.com" } },
          { emailAddress: { address: "bo@example.com" } },
        ],
      },
      saveToSentItems: true,
    });
  });

  it("sends HTML and copies the cc list, dropping empty entries", async () => {
    const req = await send({
      to: "ana@example.com",
      subject: "Report",
      body: "<p>hi</p>",
      contentType: "html",
      cc: " cy@example.com,, dee@example.com",
    });
    const message = (JSON.parse(req.body ?? "null") as { message: Record<string, unknown> })
      .message;
    expect(message["body"]).toEqual({ contentType: "HTML", content: "<p>hi</p>" });
    expect(message["ccRecipients"]).toEqual([
      { emailAddress: { address: "cy@example.com" } },
      { emailAddress: { address: "dee@example.com" } },
    ]);
  });

  it("returns ok, and throws Graph's status and body on a failed send", async () => {
    serve({ status: 202, body: "" });
    await withEnv({ MICROSOFT_OAUTH_ACCESS_TOKEN: "graph-token" }, async () => {
      expect(
        await tools.callJson("outlook_mail_send", { to: "a@example.com", subject: "s", body: "b" }),
      ).toEqual({ ok: true });
    });
    serve({ status: 400, body: "ErrorInvalidRecipients" });
    await withEnv({ MICROSOFT_OAUTH_ACCESS_TOKEN: "graph-token" }, async () => {
      await expect(
        tools.call("outlook_mail_send", { to: "nope", subject: "s", body: "b" }),
      ).rejects.toThrow("Graph 400: ErrorInvalidRecipients");
    });
  });

  it("refuses a header-injected recipient before sending anything", async () => {
    const stub = serve("{}");
    await withEnv({ MICROSOFT_OAUTH_ACCESS_TOKEN: "graph-token" }, async () => {
      await expect(
        tools.call("outlook_mail_send", {
          to: "ana@example.com\r\nBcc: eve@example.com",
          subject: "s",
          body: "b",
        }),
      ).rejects.toThrow("must not contain a line break");
    });
    expect(stub.calls).toEqual([]);
  });
});

describe("outlook_draft_create", () => {
  const CREATED =
    '{"id":"AAMk-draft","webLink":"https://outlook.office.com/?ItemID=AAMk-draft","other":1}';

  async function draft(args: Record<string, unknown>): Promise<RecordedRequest> {
    serve({ status: 201, body: CREATED });
    return only("outlook_draft_create", { subject: "Hi", body: "Hey", ...args });
  }

  it("POSTs the message itself to /me/messages: no sendMail wrapper, nothing is sent", async () => {
    const req = await draft({ to: "ana@example.com, ,bo@example.com " });
    expect(`${req.method} ${req.url}`).toBe(`POST ${GRAPH}/me/messages`);
    expect(req.headers["content-type"]).toBe("application/json");
    expect(req.headers["authorization"]).toBe("Bearer graph-token");
    expect(JSON.parse(req.body ?? "null")).toEqual({
      subject: "Hi",
      body: { contentType: "Text", content: "Hey" },
      toRecipients: [
        { emailAddress: { address: "ana@example.com" } },
        { emailAddress: { address: "bo@example.com" } },
      ],
    });
  });

  it("sends HTML and copies cc and bcc, dropping empty entries", async () => {
    const req = await draft({
      to: "ana@example.com",
      contentType: "html",
      cc: " cy@example.com,,",
      bcc: "dee@example.com",
    });
    const message = JSON.parse(req.body ?? "null") as Record<string, unknown>;
    expect(message["body"]).toEqual({ contentType: "HTML", content: "Hey" });
    expect(message["ccRecipients"]).toEqual([{ emailAddress: { address: "cy@example.com" } }]);
    expect(message["bccRecipients"]).toEqual([{ emailAddress: { address: "dee@example.com" } }]);
  });

  it("returns only the created draft's id and webLink", async () => {
    serve({ status: 201, body: CREATED });
    await withEnv({ MICROSOFT_OAUTH_ACCESS_TOKEN: "graph-token" }, async () => {
      expect(
        await tools.callJson("outlook_draft_create", {
          to: "a@example.com",
          subject: "s",
          body: "b",
        }),
      ).toEqual({ id: "AAMk-draft", webLink: "https://outlook.office.com/?ItemID=AAMk-draft" });
    });
  });

  it("throws Graph's status and body when the draft is refused", async () => {
    serve({ status: 403, body: "ErrorAccessDenied" });
    await withEnv({ MICROSOFT_OAUTH_ACCESS_TOKEN: "graph-token" }, async () => {
      await expect(
        tools.call("outlook_draft_create", { to: "a@example.com", subject: "s", body: "b" }),
      ).rejects.toThrow("Graph 403: ErrorAccessDenied");
    });
  });

  it("refuses a header-injected recipient, cc or bcc before any request", async () => {
    const stub = serve("{}");
    await withEnv({ MICROSOFT_OAUTH_ACCESS_TOKEN: "graph-token" }, async () => {
      for (const extra of [
        { to: "a@example.com\r\nBcc: eve@example.com" },
        { to: "a@example.com", cc: "b@example.com\nX: y" },
        { to: "a@example.com", bcc: "b@example.com\nX: y" },
      ]) {
        await expect(
          tools.call("outlook_draft_create", { subject: "s", body: "b", ...extra }),
        ).rejects.toThrow("must not contain a line break");
      }
    });
    expect(stub.calls).toEqual([]);
  });

  it("names the missing token and sends nothing", async () => {
    const stub = serve("{}");
    await expect(
      tools.call("outlook_draft_create", { to: "a@example.com", subject: "s", body: "b" }),
    ).rejects.toThrow("MICROSOFT_OAUTH_ACCESS_TOKEN");
    expect(stub.calls).toEqual([]);
  });
});
