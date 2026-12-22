// Updating and deleting events.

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
import {
  API,
  END,
  END_AFTER,
  FULL_SCOPE,
  gatewayTools,
  log,
  NO_UPDATE,
  RECURRING_ZONE,
  SAME_KIND,
  START,
  TIMED,
  TOGETHER,
  TOKEN,
} from "./write-fixtures.ts";

let http: FetchStub | undefined;

function serve(reply: StubReply | ((req: RecordedRequest) => StubReply | undefined)): FetchStub {
  http?.restore();
  http = stubFetch(reply);
  return http;
}

beforeEach(() => {
  resetConnectorModeForTests();
});

afterEach(() => {
  http?.restore();
  http = undefined;
  resetConnectorModeForTests();
});

describe("google calendar write requests (gateway mode)", () => {
  let tools: CapturedTools;

  beforeEach(async () => {
    setConnectorMode("gateway");
    tools = await gatewayTools(FULL_SCOPE);
  });

  /** Call `name` with the token set; return the one request it made. */
  async function request(
    name: string,
    args: Record<string, unknown>,
    reply: StubReply = '{"id":"evt1"}',
  ): Promise<RecordedRequest> {
    const stub = serve(reply);
    await withEnv({ GOOGLE_OAUTH_ACCESS_TOKEN: TOKEN }, async () => {
      await tools.call(name, args);
    });
    return stub.only;
  }

  /** Call `name` and expect it to throw `message` before any request. */
  async function refusedBeforeRequest(
    name: string,
    args: Record<string, unknown>,
    message: string,
  ): Promise<void> {
    const stub = serve("{}");
    await withEnv({ GOOGLE_OAUTH_ACCESS_TOKEN: TOKEN }, async () => {
      await expect(tools.call(name, args)).rejects.toThrow(message);
    });
    expect(stub.calls).toEqual([]);
  }

  describe("gcal_event_update", () => {
    it("PATCHes only the fields it is given, at the encoded event, asking Google to notify nobody by default", async () => {
      const req = await request("gcal_event_update", {
        eventId: "abc_20261201T080000Z",
        summary: "Renamed",
      });
      expect(`${req.method} ${req.url}`).toBe(
        `PATCH ${API}/calendars/primary/events/abc_20261201T080000Z?sendUpdates=none`,
      );
      expect(JSON.parse(req.body ?? "null")).toEqual({ summary: "Renamed" });
      expect(req.redirect).toBe("manual");
    });

    it("clears the other kind of time when it moves an event, and replaces the guest list", async () => {
      const req = await request("gcal_event_update", {
        calendarId: "c@x/..",
        eventId: "..%2f",
        start: { date: "2026-12-01" },
        end: { date: "2026-12-02" },
        attendees: [],
        description: "",
        sendUpdates: "all",
      });
      expect(req.url).toBe(`${API}/calendars/c%40x%2F../events/..%252f?sendUpdates=all`);
      expect(JSON.parse(req.body ?? "null")).toEqual({
        description: "",
        start: { date: "2026-12-01", dateTime: null },
        end: { date: "2026-12-02", dateTime: null },
        attendees: [],
      });
      const timed = await request("gcal_event_update", {
        eventId: "e1",
        start: START,
        end: { dateTime: "2026-12-01T11:00:00+02:00" },
        attendees: ["ada@example.com"],
        location: "Room 5",
      });
      expect(JSON.parse(timed.body ?? "null")).toEqual({
        location: "Room 5",
        start: { ...START, date: null },
        end: { dateTime: "2026-12-01T11:00:00+02:00", date: null },
        attendees: [{ email: "ada@example.com" }],
      });
      const rule = await request("gcal_event_update", {
        eventId: "series1",
        recurrence: ["RRULE:FREQ=DAILY;COUNT=2"],
      });
      expect(JSON.parse(rule.body ?? "null")).toEqual({ recurrence: ["RRULE:FREQ=DAILY;COUNT=2"] });
    });

    it("refuses moving a recurring series to times without a zone on both ends", async () => {
      await refusedBeforeRequest(
        "gcal_event_update",
        {
          eventId: "series1",
          start: START,
          end: { dateTime: "2026-12-01T11:00:00+02:00" },
          recurrence: ["RRULE:FREQ=DAILY;COUNT=2"],
        },
        RECURRING_ZONE,
      );
    });

    it("refuses an update that changes nothing, before any request", async () => {
      await refusedBeforeRequest("gcal_event_update", { eventId: "e1" }, NO_UPDATE);
      await refusedBeforeRequest(
        "gcal_event_update",
        { eventId: "e1", calendarId: "team@x", sendUpdates: "all" },
        NO_UPDATE,
      );
    });

    it("refuses a start without an end, an end without a start, and an inverted range", async () => {
      await refusedBeforeRequest("gcal_event_update", { eventId: "e1", start: START }, TOGETHER);
      await refusedBeforeRequest("gcal_event_update", { eventId: "e1", end: END }, TOGETHER);
      await refusedBeforeRequest(
        "gcal_event_update",
        { eventId: "e1", start: END, end: START },
        END_AFTER,
      );
      await refusedBeforeRequest(
        "gcal_event_update",
        { eventId: "e1", start: START, end: { date: "2026-12-02" } },
        SAME_KIND,
      );
    });

    it("refuses bad ids and bad fields at the schema", async () => {
      for (const [args, why] of [
        [{ eventId: "", summary: "x" }, "Too small"],
        [{ eventId: "..", summary: "x" }, "must not be a dot segment"],
        [{ eventId: "e1", calendarId: "..", summary: "x" }, "must not be a dot segment"],
        [{ eventId: "x".repeat(1025), summary: "x" }, "Too big"],
        [{ eventId: "e1", attendees: ["nope"] }, "Invalid email"],
        [
          { eventId: "e1", recurrence: ["RRULE:FREQ=DAILY\r\nX:y"] },
          "must not contain a line break",
        ],
        [{ eventId: "e1", recurrence: [] }, "Too small"],
        [{ eventId: "e1", summary: "" }, "Too small"],
      ] as const) {
        await refusedBeforeRequest("gcal_event_update", args, why);
      }
    });
  });

  describe("gcal_event_delete", () => {
    it("DELETEs the encoded event, asking Google to notify nobody by default, and reports the deletion", async () => {
      const stub = serve({ status: 204, body: "" });
      let answer: unknown;
      await withEnv({ GOOGLE_OAUTH_ACCESS_TOKEN: TOKEN }, async () => {
        answer = await tools.callJson("gcal_event_delete", { eventId: "e 1/2" });
      });
      expect(log(stub)).toEqual([
        `DELETE ${API}/calendars/primary/events/e%201%2F2?sendUpdates=none`,
      ]);
      expect(stub.only.redirect).toBe("manual");
      expect(answer).toEqual({ deleted: true, calendarId: "primary", eventId: "e 1/2" });
    });

    it("carries sendUpdates and an encoded calendar id", async () => {
      const req = await request(
        "gcal_event_delete",
        { calendarId: "team@group.calendar.google.com", eventId: "e1", sendUpdates: "all" },
        { status: 204, body: "" },
      );
      expect(req.url).toBe(
        `${API}/calendars/team%40group.calendar.google.com/events/e1?sendUpdates=all`,
      );
    });

    it("reports a 410 as already deleted, never as a deletion", async () => {
      serve({ status: 410, body: '{"error":{"code":410,"message":"Resource has been deleted"}}' });
      let answer: unknown;
      await withEnv({ GOOGLE_OAUTH_ACCESS_TOKEN: TOKEN }, async () => {
        answer = await tools.callJson("gcal_event_delete", { eventId: "e1" });
      });
      expect(answer).toEqual({
        deleted: false,
        alreadyDeleted: true,
        calendarId: "primary",
        eventId: "e1",
        message:
          "Google Calendar answered 410 Gone: the event was already deleted, so this call deleted nothing",
      });
    });

    it("surfaces any other failure with its status and a bounded snippet", async () => {
      serve({ status: 404, body: `{"error":"Not Found"}${"x".repeat(1000)}` });
      await withEnv({ GOOGLE_OAUTH_ACCESS_TOKEN: TOKEN }, async () => {
        const err = await tools
          .call("gcal_event_delete", { eventId: "e1" })
          .catch((e: unknown) => e);
        expect(err).toBeInstanceOf(Error);
        const message = (err as Error).message;
        expect(message).toStartWith('Google Calendar API 404: {"error":"Not Found"}');
        expect(message.length).toBeLessThan(400);
      });
    });

    it("refuses bad ids at the schema", async () => {
      await refusedBeforeRequest(
        "gcal_event_delete",
        { eventId: ".." },
        "must not be a dot segment",
      );
      await refusedBeforeRequest(
        "gcal_event_delete",
        { eventId: "e1", calendarId: "." },
        "must not be a dot segment",
      );
      await refusedBeforeRequest(
        "gcal_event_delete",
        { eventId: "e1", sendUpdates: "nobody" },
        "Invalid option",
      );
    });
  });

  describe("every write", () => {
    const CALLS: readonly (readonly [string, string, Record<string, unknown>])[] = [
      ["gcal_event_create", "POST", TIMED],
      ["gcal_event_update", "PATCH", { eventId: "e1", summary: "x" }],
      ["gcal_event_delete", "DELETE", { eventId: "e1" }],
    ];

    it("refuses a redirect rather than follow it with the token", async () => {
      for (const [name, method, args] of CALLS) {
        const stub = serve({ status: 307, headers: { Location: "https://evil.example/steal" } });
        await withEnv({ GOOGLE_OAUTH_ACCESS_TOKEN: TOKEN }, async () => {
          await expect(tools.call(name, args)).rejects.toThrow(
            `Google Calendar API answered a ${method} with a redirect (307); the write may or may not have been applied`,
          );
        });
        expect(stub.calls.map((c) => new URL(c.url).host)).toEqual(["www.googleapis.com"]);
      }
    });

    it("quotes Google's status and body, and never the token", async () => {
      for (const [name, , args] of CALLS) {
        serve({ status: 403, body: '{"error":{"message":"Insufficient Permission"}}' });
        await withEnv({ GOOGLE_OAUTH_ACCESS_TOKEN: TOKEN }, async () => {
          const err = await tools.call(name, args).catch((e: unknown) => e);
          expect(err).toBeInstanceOf(Error);
          const message = (err as Error).message;
          expect(message).toBe(
            'Google Calendar API 403: {"error":{"message":"Insufficient Permission"}}',
          );
          expect(message).not.toContain(TOKEN);
        });
      }
    });

    it("refuses without a token, naming the variable, before any request", async () => {
      for (const [name, , args] of CALLS) {
        const stub = serve("{}");
        await withEnv({ GOOGLE_OAUTH_ACCESS_TOKEN: undefined }, async () => {
          await expect(tools.call(name, args)).rejects.toThrow(
            "GOOGLE_OAUTH_ACCESS_TOKEN is not set",
          );
        });
        expect(stub.calls).toEqual([]);
      }
    });
  });
});
