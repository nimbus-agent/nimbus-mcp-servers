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
  RECURRING_ZONE,
  SAME_KIND,
  START,
  TIMED,
  TOKEN,
} from "./write-fixtures.ts";

const END_DATE_AFTER =
  "end.date must be after start.date: Google's end date is exclusive, so a one-day event on 2026-12-01 ends on 2026-12-02";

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

  describe("gcal_event_create", () => {
    it("POSTs the event to the primary calendar, asking Google to notify nobody by default", async () => {
      const req = await request("gcal_event_create", TIMED);
      expect(`${req.method} ${req.url}`).toBe(
        `POST ${API}/calendars/primary/events?sendUpdates=none`,
      );
      expect(JSON.parse(req.body ?? "null")).toEqual(TIMED);
      expect(req.headers["authorization"]).toBe(`Bearer ${TOKEN}`);
      expect(req.headers["content-type"]).toBe("application/json");
      expect(req.redirect).toBe("manual");
      expect(req.url).not.toContain("conferenceDataVersion");
    });

    it("sends every optional field it is given, attendees as {email}, to an encoded calendar", async () => {
      const req = await request("gcal_event_create", {
        ...TIMED,
        calendarId: "team/x@group.calendar.google.com",
        description: "Agenda",
        location: "Room 4",
        attendees: ["ada@example.com", "grace@example.org"],
        recurrence: [
          "RRULE:FREQ=WEEKLY;COUNT=4",
          "EXDATE:20261208T080000Z",
          "EXDATE;TZID=Europe/Berlin:20261215T090000",
          "RDATE;VALUE=DATE:20261224",
        ],
        sendUpdates: "all",
      });
      expect(req.url).toBe(
        `${API}/calendars/team%2Fx%40group.calendar.google.com/events?sendUpdates=all`,
      );
      expect(JSON.parse(req.body ?? "null")).toEqual({
        summary: "Planning",
        description: "Agenda",
        location: "Room 4",
        start: START,
        end: END,
        attendees: [{ email: "ada@example.com" }, { email: "grace@example.org" }],
        recurrence: [
          "RRULE:FREQ=WEEKLY;COUNT=4",
          "EXDATE:20261208T080000Z",
          "EXDATE;TZID=Europe/Berlin:20261215T090000",
          "RDATE;VALUE=DATE:20261224",
        ],
      });
    });

    it("sends an all-day event as dates, and a timed one without a zone as given", async () => {
      const allDay = await request("gcal_event_create", {
        summary: "Offsite",
        start: { date: "2026-12-01" },
        end: { date: "2026-12-03" },
        sendUpdates: "externalOnly",
      });
      expect(allDay.url).toEndWith("?sendUpdates=externalOnly");
      expect(JSON.parse(allDay.body ?? "null")).toEqual({
        summary: "Offsite",
        start: { date: "2026-12-01" },
        end: { date: "2026-12-03" },
      });
      const zoneless = await request("gcal_event_create", {
        summary: "Call",
        start: { dateTime: "2026-12-01T10:00:00Z" },
        end: { dateTime: "2026-12-01T10:30:00Z" },
      });
      expect(JSON.parse(zoneless.body ?? "null")).toEqual({
        summary: "Call",
        start: { dateTime: "2026-12-01T10:00:00Z" },
        end: { dateTime: "2026-12-01T10:30:00Z" },
      });
    });

    it("refuses a malformed time at the schema", async () => {
      for (const [start, why] of [
        [{ dateTime: "2026-12-01T10:00:00" }, "Invalid ISO datetime"],
        [{ dateTime: "tomorrow" }, "Invalid ISO datetime"],
        [{ date: "2026-13-01" }, "Invalid ISO date"],
        [{ date: "2026-12-01T00:00:00Z" }, "Invalid ISO date"],
        [
          { dateTime: "2026-12-01T10:00:00Z", date: "2026-12-01" },
          "give exactly one of dateTime (a timed event) or date (an all-day event)",
        ],
        [{}, "give exactly one of dateTime (a timed event) or date (an all-day event)"],
        [
          { date: "2026-12-01", timeZone: "Europe/Berlin" },
          "timeZone goes with dateTime, not with an all-day date",
        ],
        [
          { dateTime: "2026-12-01T10:00:00Z", timeZone: "Mars/Olympus" },
          "timeZone must be an IANA time zone name such as Europe/Berlin",
        ],
        [
          { dateTime: "2026-12-01T10:00:00Z", timeZone: "+02:00" },
          "timeZone must be an IANA time zone name such as Europe/Berlin",
        ],
        [{ dateTime: "2026-12-01T10:00:00Z", extra: 1 }, "Unrecognized key"],
      ] as const) {
        await refusedBeforeRequest("gcal_event_create", { ...TIMED, start }, why);
      }
    });

    it("refuses an end that is not after the start, or a mix of kinds", async () => {
      await refusedBeforeRequest("gcal_event_create", { ...TIMED, end: START }, END_AFTER);
      await refusedBeforeRequest(
        "gcal_event_create",
        { ...TIMED, start: END, end: START },
        END_AFTER,
      );
      await refusedBeforeRequest(
        "gcal_event_create",
        { summary: "Offsite", start: { date: "2026-12-01" }, end: { date: "2026-12-01" } },
        END_DATE_AFTER,
      );
      await refusedBeforeRequest(
        "gcal_event_create",
        { summary: "Offsite", start: { date: "2026-12-01" }, end: END },
        SAME_KIND,
      );
    });

    it("refuses a recurrence line that is not RRULE, EXRULE, RDATE or EXDATE, or holds a line break", async () => {
      const prefix =
        "must start with RRULE:, EXRULE:, RDATE or EXDATE (only RDATE and EXDATE take TZID or VALUE parameters) and hold no control character";
      for (const [line, why] of [
        ["FREQ=DAILY", prefix],
        ["rrule:FREQ=DAILY", prefix],
        ["DTSTART:20261201T100000Z", prefix],
        ["ATTENDEE:mailto:x@example.com", prefix],
        ["RRULE:", prefix],
        ["RRULE;TZID=Europe/Berlin:FREQ=DAILY", prefix],
        ["EXDATE;X-FOO=1:20261208T100000", prefix],
        ["EXDATE;TZID=:20261208T100000", prefix],
        ["EXDATE;VALUE=TEXT:x", prefix],
        ["EXDATE;TZID=Europe/Berlin", prefix],
        ["RRULE:FREQ=DAILY\r\nATTENDEE:mailto:x@example.com", "must not contain a line break"],
        ["RRULE:FREQ=DAILY\nX", "must not contain a line break"],
        ["RRULE:FREQ=DAILY\tX", prefix],
        ["RRULE:FREQ=DAILY\u0085X", prefix],
        ["RRULE:FREQ=DAILY\u2028X", prefix],
        ["RRULE:FREQ=DAILY\u2029X", prefix],
        ["EXDATE;TZID=Europe/Berlin\u0085:20261208T100000", prefix],
      ] as const) {
        await refusedBeforeRequest("gcal_event_create", { ...TIMED, recurrence: [line] }, why);
      }
      await refusedBeforeRequest(
        "gcal_event_create",
        { ...TIMED, recurrence: Array.from({ length: 11 }, () => "RRULE:FREQ=DAILY") },
        "Too big",
      );
    });

    it("refuses a recurring timed event without a time zone on both ends", async () => {
      await refusedBeforeRequest(
        "gcal_event_create",
        {
          summary: "Standup",
          start: { dateTime: "2026-12-01T09:00:00Z" },
          end: { dateTime: "2026-12-01T09:15:00Z", timeZone: "UTC" },
          recurrence: ["RRULE:FREQ=DAILY"],
        },
        RECURRING_ZONE,
      );
    });

    it("refuses bad attendees, a bad calendar id and an unknown sendUpdates at the schema", async () => {
      for (const [args, why] of [
        [{ attendees: ["not-an-email"] }, "Invalid email"],
        [{ attendees: ["Ada <ada@example.com>"] }, "Invalid email"],
        [
          { attendees: ["ada@example.com", "ADA@example.com"] },
          "attendees must not name the same email twice",
        ],
        [
          { attendees: Array.from({ length: 101 }, (_, i) => `p${String(i)}@example.com`) },
          "Too big",
        ],
        [{ calendarId: ".." }, "must not be a dot segment"],
        [{ calendarId: "." }, "must not be a dot segment"],
        [{ sendUpdates: "everyone" }, "Invalid option"],
        [{ summary: "" }, "Too small"],
        [{ summary: "x".repeat(1025) }, "Too big"],
        [{ location: "x".repeat(1025) }, "Too big"],
        [{ description: "x".repeat(8193) }, "Too big"],
      ] as const) {
        await refusedBeforeRequest("gcal_event_create", { ...TIMED, ...args }, why);
      }
    });

    it("never forwards a field it does not define, such as conferenceData", async () => {
      const req = await request("gcal_event_create", {
        ...TIMED,
        conferenceData: { createRequest: { requestId: "r" } },
        visibility: "public",
      });
      expect(JSON.parse(req.body ?? "null")).toEqual(TIMED);
      expect(req.url).toBe(`${API}/calendars/primary/events?sendUpdates=none`);
    });
  });
});
