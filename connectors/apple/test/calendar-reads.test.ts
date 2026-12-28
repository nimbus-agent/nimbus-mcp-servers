// Listing events and reading one.

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { parseResult } from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { registerAppleCalendarTools } from "../src/calendar-tools.ts";
import { makeFakeCalDavClient, stubServer, WORK_CAL } from "./calendar-fixtures.ts";

// These cases exercise the TOOL SURFACE, not the consent gate, and pass a minimal fake server.
// Gateway mode is the shape they were written against: the connector registers everything and
// executor.ts (I2) is the gate there. Reset on BOTH sides — bun test runs many files in ONE
// process, so an unreset lock would change every file that runs after this one.
beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
});
afterEach(() => {
  resetConnectorModeForTests();
});
const CAPPED_NOTES_LEN = 2000;

// ---------------------------------------------------------------------------
// apple_calendar_list
// ---------------------------------------------------------------------------

describe("apple_calendar_list", () => {
  it("returns events from all calendars with attendees included", async () => {
    const { client } = makeFakeCalDavClient();
    const { server, tools } = stubServer();

    registerAppleCalendarTools(server as never, {
      calendar: client,
      now: () => "20260601T000000Z",
    });

    const result = parseResult(
      await tools.apple_calendar_list({
        startUtc: "20260601T000000Z",
        endUtc: "20260601T235959Z",
      }),
    ) as { items: unknown[] };

    expect(result.items).toHaveLength(2);

    const first = result.items[0] as {
      uid: string;
      summary: string;
      attendees: string[];
      notes: string;
      calendar: string;
    };
    expect(first.uid).toBe("event-1");
    expect(first.summary).toBe("Standup");
    expect(first.attendees).toEqual(["a@icloud.com", "b@icloud.com"]);
    expect(first.calendar).toBe("Work");

    const second = result.items[1] as {
      uid: string;
      attendees: string[];
      calendar: string;
    };
    expect(second.uid).toBe("event-2");
    expect(second.attendees).toEqual(["sister@example.com"]);
    expect(second.calendar).toBe("Home");
  });

  it("caps event notes (description) at 2000 chars", async () => {
    const { client } = makeFakeCalDavClient();
    const { server, tools } = stubServer();

    registerAppleCalendarTools(server as never, {
      calendar: client,
      now: () => "20260601T000000Z",
    });

    const result = parseResult(
      await tools.apple_calendar_list({
        startUtc: "20260601T000000Z",
        endUtc: "20260601T235959Z",
      }),
    ) as { items: { notes: string }[] };

    // The first event has a 5000-char description — must be capped at 2000.
    expect(result.items[0]?.notes.length).toBeLessThanOrEqual(CAPPED_NOTES_LEN);
    expect(result.items[0]?.notes).toHaveLength(CAPPED_NOTES_LEN);
  });

  it("filters to the requested calendar when calendar arg is supplied", async () => {
    const { client } = makeFakeCalDavClient();
    const { server, tools } = stubServer();

    registerAppleCalendarTools(server as never, {
      calendar: client,
      now: () => "20260601T000000Z",
    });

    const result = parseResult(
      await tools.apple_calendar_list({
        startUtc: "20260601T000000Z",
        endUtc: "20260601T235959Z",
        calendar: "Work",
      }),
    ) as { items: { calendar: string }[] };

    expect(result.items).toHaveLength(1);
    expect(result.items[0]?.calendar).toBe("Work");
  });

  it("stops reading calendars once maxInstances events are collected", async () => {
    const read: string[] = [];
    const { client } = makeFakeCalDavClient();
    const listEvents = client.listEvents;
    const { server, tools } = stubServer();

    registerAppleCalendarTools(server as never, {
      calendar: {
        ...client,
        listEvents: async (cal, window) => {
          read.push(cal.displayName);
          return listEvents(cal, window);
        },
      },
      now: () => "20260601T000000Z",
      config: { maxInstances: 1 },
    });

    const result = parseResult(
      await tools["apple_calendar_list"]!({
        startUtc: "20260601T000000Z",
        endUtc: "20260601T235959Z",
      }),
    ) as { items: { uid: string }[] };

    expect(result.items.map((i) => i.uid)).toEqual(["event-1"]);
    // Home is never asked for its events: the cap was reached on Work.
    expect(read).toEqual(["Work"]);
  });

  it("reports empty notes for an event without a description", async () => {
    const { client } = makeFakeCalDavClient({
      listCalendars: async () => [WORK_CAL],
      listEvents: async () => [
        {
          href: "/calendars/work/bare.ics",
          event: {
            uid: "bare",
            recurrenceId: null,
            summary: "Focus",
            description: null,
            location: null,
            start: "20260601T120000Z",
            end: "20260601T130000Z",
            allDay: false,
            status: null,
            organizer: null,
            attendees: [],
            rrule: null,
            dtstamp: "20260601T000000Z",
          },
        },
      ],
    });
    const { server, tools } = stubServer();
    registerAppleCalendarTools(server as never, { calendar: client, now: () => "x" });

    const result = parseResult(
      await tools["apple_calendar_list"]!({
        startUtc: "20260601T000000Z",
        endUtc: "20260601T235959Z",
      }),
    ) as { items: { uid: string; notes: string }[] };
    expect(result.items).toEqual([expect.objectContaining({ uid: "bare", notes: "" })]);
  });

  it("refuses arguments its schema rejects before touching the calendar", async () => {
    let listed = 0;
    const { client } = makeFakeCalDavClient({
      listCalendars: async () => {
        listed += 1;
        return [];
      },
    });
    const { server, tools } = stubServer();
    registerAppleCalendarTools(server as never, { calendar: client, now: () => "x" });

    await expect(tools["apple_calendar_list"]!({ startUtc: "", endUtc: "e" })).rejects.toThrow(
      /"startUtc"[\s\S]*Too small/,
    );
    expect(listed).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// apple_calendar_event_get
// ---------------------------------------------------------------------------

describe("apple_calendar_event_get", () => {
  const PARSED = {
    uid: "event-1",
    summary: "Standup",
    start: "20260601T090000Z",
    end: "20260601T091500Z",
    allDay: false,
    location: "Room 1",
    organizer: "boss@icloud.com",
    status: "CONFIRMED",
    attendees: ["a@icloud.com"],
    rrule: null,
    description: "N".repeat(5000),
    dtstamp: "20260601T000000Z",
  };

  it("returns the ViewEvent shape of apple_calendar_list plus the etag, notes capped", async () => {
    const asked: string[] = [];
    const { client } = makeFakeCalDavClient({
      getEvent: async (href) => {
        asked.push(href);
        return { calendar: "Work", etag: '"abc"', event: PARSED };
      },
    });
    const { server, tools } = stubServer();
    registerAppleCalendarTools(server as never, {
      calendar: client,
      now: () => "20260601T000000Z",
    });
    const out = parseResult(
      await tools.apple_calendar_event_get({
        href: "https://caldav.icloud.com/calendars/work/e1.ics",
      }),
    ) as Record<string, unknown>;
    expect(asked).toEqual(["https://caldav.icloud.com/calendars/work/e1.ics"]);
    expect(out["etag"]).toBe('"abc"');
    expect(out["calendar"]).toBe("Work");
    expect(out["summary"]).toBe("Standup");
    expect(out["href"]).toBe("https://caldav.icloud.com/calendars/work/e1.ics");
    expect(out["notes"] as string).toHaveLength(CAPPED_NOTES_LEN);
  });

  it("refuses an empty href and propagates the client's refusal", async () => {
    const { client } = makeFakeCalDavClient({
      getEvent: async () => {
        throw new Error("href is not in one of your calendars");
      },
    });
    const { server, tools } = stubServer();
    registerAppleCalendarTools(server as never, {
      calendar: client,
      now: () => "20260601T000000Z",
    });
    await expect(tools.apple_calendar_event_get({ href: "" })).rejects.toThrow();
    await expect(
      tools.apple_calendar_event_get({ href: "https://evil.example/x.ics" }),
    ).rejects.toThrow("href is not in one of your calendars");
  });
});
