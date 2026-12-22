// Calendar writes, and redirects refused with the token.

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  type ApprovedWrite,
  approvedStandaloneWrite,
  type CapturedTools,
  type FetchStub,
  type RecordedRequest,
  type StubReply,
  stubFetch,
  withEnv,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { registerOutlookTools } from "../src/tools.ts";
import { GRAPH, register } from "./tools-fixtures.ts";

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

describe("outlook calendar writes", () => {
  it("calendar_create POSTs a UTC event with no body or attendees by default", async () => {
    const stub = serve('{"id":"new-event"}');
    let out: unknown;
    await withEnv({ MICROSOFT_OAUTH_ACCESS_TOKEN: "graph-token" }, async () => {
      out = await tools.callJson("outlook_calendar_create", {
        subject: "Standup",
        startDateTime: "2026-10-05T09:00:00",
        endDateTime: "2026-10-05T09:15:00",
      });
    });
    expect(out).toEqual({ id: "new-event" });
    expect(stub.only.method).toBe("POST");
    expect(stub.only.url).toBe(`${GRAPH}/me/events`);
    expect(JSON.parse(stub.only.body ?? "null")).toEqual({
      subject: "Standup",
      start: { dateTime: "2026-10-05T09:00:00", timeZone: "UTC" },
      end: { dateTime: "2026-10-05T09:15:00", timeZone: "UTC" },
    });
  });

  it("calendar_create carries the time zone, a text body and required attendees", async () => {
    const req = await (async () => {
      serve('{"id":"e"}');
      return only("outlook_calendar_create", {
        subject: "Planning",
        startDateTime: "2026-10-06T14:00:00",
        endDateTime: "2026-10-06T15:00:00",
        timeZone: "Europe/Berlin",
        body: "Agenda: Q4",
        attendees: "ana@example.com, , bo@example.com",
      });
    })();
    expect(JSON.parse(req.body ?? "null")).toEqual({
      subject: "Planning",
      start: { dateTime: "2026-10-06T14:00:00", timeZone: "Europe/Berlin" },
      end: { dateTime: "2026-10-06T15:00:00", timeZone: "Europe/Berlin" },
      body: { contentType: "Text", content: "Agenda: Q4" },
      attendees: [
        { emailAddress: { address: "ana@example.com" }, type: "required" },
        { emailAddress: { address: "bo@example.com" }, type: "required" },
      ],
    });
  });

  it("calendar_delete DELETEs one encoded event and reports ok", async () => {
    const stub = serve({ status: 204, body: "" });
    let out: unknown;
    await withEnv({ MICROSOFT_OAUTH_ACCESS_TOKEN: "graph-token" }, async () => {
      out = await tools.callJson("outlook_calendar_delete", { eventId: "AAMk/9" });
    });
    expect(out).toEqual({ ok: true });
    expect(stub.only.method).toBe("DELETE");
    expect(stub.only.url).toBe(`${GRAPH}/me/events/AAMk%2F9`);
  });

  it("calendar_delete throws Graph's status and body when the event cannot be deleted", async () => {
    serve({ status: 404, body: "ErrorItemNotFound" });
    await withEnv({ MICROSOFT_OAUTH_ACCESS_TOKEN: "graph-token" }, async () => {
      await expect(tools.call("outlook_calendar_delete", { eventId: "gone" })).rejects.toThrow(
        "Graph 404: ErrorItemNotFound",
      );
    });
  });

  it("calendar_delete, approved standalone, audits the event id as the pre-state it destroys", async () => {
    resetConnectorModeForTests();
    setConnectorMode("standalone");
    const stub = serve({ status: 204, body: "" });
    let run: ApprovedWrite | undefined;
    await withEnv(
      { MICROSOFT_OAUTH_ACCESS_TOKEN: "graph-token", MICROSOFT_OAUTH_SCOPES: undefined },
      async () => {
        run = await approvedStandaloneWrite(
          registerOutlookTools,
          { NIMBUS_MCP_OUTLOOK_WRITE_SCOPE: "calendar:AAMk/9" },
          "outlook_calendar_delete",
          { eventId: "AAMk/9" },
        );
      },
    );
    expect(run?.answer).toEqual({ ok: true });
    expect(`${stub.only.method} ${stub.only.url}`).toBe(`DELETE ${GRAPH}/me/events/AAMk%2F9`);
    expect(run?.audit.map((e) => e.outcome)).toEqual(["requested", "accepted", "executed"]);
    expect(run?.audit[2]?.detail["preState"]).toEqual({ eventId: "AAMk/9" });
    expect(run?.chain).toEqual({ ok: true, count: 3 });
  });

  it("mail_send checks every recipient: a cc outside the scope is refused before any prompt or send", async () => {
    resetConnectorModeForTests();
    setConnectorMode("standalone");
    const stub = serve({ status: 202, body: "" });
    const scope = { NIMBUS_MCP_OUTLOOK_WRITE_SCOPE: "recipient:ada@example.com" };
    let refused: ApprovedWrite | undefined;
    let allowed: ApprovedWrite | undefined;
    await withEnv(
      { MICROSOFT_OAUTH_ACCESS_TOKEN: "graph-token", MICROSOFT_OAUTH_SCOPES: undefined },
      async () => {
        refused = await approvedStandaloneWrite(registerOutlookTools, scope, "outlook_mail_send", {
          to: "ada@example.com",
          cc: "eve@elsewhere.example",
          subject: "hi",
          body: "b",
        });
        expect(stub.calls).toEqual([]);
        allowed = await approvedStandaloneWrite(
          registerOutlookTools,
          { NIMBUS_MCP_OUTLOOK_WRITE_SCOPE: "recipient:ada@example.com,recipient:bob@example.com" },
          "outlook_mail_send",
          { to: "ada@example.com, bob@example.com", subject: "hi", body: "b" },
        );
      },
    );
    expect(JSON.stringify(refused?.answer)).toContain(
      "out of scope: recipient:eve@elsewhere.example is not in NIMBUS_MCP_OUTLOOK_WRITE_SCOPE",
    );
    expect(refused?.audit.map((e) => e.outcome)).toEqual(["refused"]);
    // A two-recipient `to` could never be scoped before: now each address is its own term.
    expect(allowed?.answer).toEqual({ ok: true });
    expect(stub.calls).toHaveLength(1);
  });

  it("mail_send delivers to exactly the addresses it checked, a quoted comma included", async () => {
    resetConnectorModeForTests();
    setConnectorMode("standalone");
    const stub = serve({ status: 202, body: "" });
    let run: ApprovedWrite | undefined;
    await withEnv(
      { MICROSOFT_OAUTH_ACCESS_TOKEN: "graph-token", MICROSOFT_OAUTH_SCOPES: undefined },
      async () => {
        run = await approvedStandaloneWrite(
          registerOutlookTools,
          { NIMBUS_MCP_OUTLOOK_WRITE_SCOPE: "recipient:ada@example.com" },
          "outlook_mail_send",
          { to: '"Lovelace, Ada" <ada@example.com>', subject: "hi", body: "b" },
        );
      },
    );
    expect(run?.answer).toEqual({ ok: true });
    const sent = JSON.parse(stub.only.body ?? "null") as {
      message: { toRecipients: unknown };
    };
    // A plain split on "," handed Graph '"Lovelace' and 'Ada" <ada@example.com>'.
    expect(sent.message.toRecipients).toEqual([{ emailAddress: { address: "ada@example.com" } }]);
  });
});

describe("outlook never sends its token across a redirect", () => {
  it("a read refuses a redirect to another origin and sends nothing there", async () => {
    const stub = serve({ status: 302, headers: { location: "https://evil.example/steal" } });
    await withEnv({ MICROSOFT_OAUTH_ACCESS_TOKEN: "graph-token" }, async () => {
      await expect(tools.call("outlook_mail_folders", {})).rejects.toThrow(
        "Graph redirected to another origin; refused",
      );
    });
    expect(stub.calls).toHaveLength(1);
    expect(stub.only.redirect).toBe("manual");
  });

  it("a write refuses a 3xx instead of replaying it", async () => {
    const stub = serve({ status: 307, headers: { location: `${GRAPH}/me/events/e1` } });
    await withEnv({ MICROSOFT_OAUTH_ACCESS_TOKEN: "graph-token" }, async () => {
      await expect(tools.call("outlook_calendar_delete", { eventId: "e1" })).rejects.toThrow(
        "Graph answered a DELETE with a redirect (307)",
      );
    });
    expect(stub.calls).toHaveLength(1);
  });

  it("still refuses a nextLink on another origin before anything is sent", async () => {
    const stub = serve("{}");
    await withEnv({ MICROSOFT_OAUTH_ACCESS_TOKEN: "graph-token" }, async () => {
      await expect(
        tools.call("outlook_mail_folders", { nextLink: "https://evil.example/next" }),
      ).rejects.toThrow("refusing to fetch cross-origin URL");
    });
    expect(stub.calls).toEqual([]);
  });
});
