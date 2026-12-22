// Fake server and CalDAV client shared by the calendar tool tests.

import type { CalDavClient, CalendarRef } from "../src/caldav-core.ts";

// ---------------------------------------------------------------------------
// Stub MCP server (mirrors tools.test.ts pattern)
// ---------------------------------------------------------------------------

export function stubServer() {
  const tools: Record<string, (input: unknown) => Promise<unknown>> = {};
  return {
    server: {
      // The consent kit registers through `registerTool`, which returns a handle; the deprecated
      // `tool` below is what the read tools still use. Both record into the same map.
      registerTool: (
        name: string,
        _cfg: unknown,
        cb: (i: unknown) => Promise<unknown>,
      ): { disable: () => void } => {
        tools[name] = cb;
        return { disable: () => undefined };
      },
      tool: (
        name: string,
        _desc: string,
        _schema: unknown,
        cb: (i: unknown) => Promise<unknown>,
      ) => {
        tools[name] = cb;
      },
    },
    tools,
  };
}

/** Parse the JSON payload from an mcpJsonResult content envelope. */
export function parseResult(result: unknown): unknown {
  if (
    typeof result === "object" &&
    result !== null &&
    "content" in result &&
    Array.isArray((result as { content: unknown[] }).content)
  ) {
    const first = (result as { content: { type: string; text: string }[] }).content[0];
    if (first?.type === "text") {
      return JSON.parse(first.text) as unknown;
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// Fake CalDavClient
// ---------------------------------------------------------------------------

export const WORK_CAL: CalendarRef = {
  url: "https://caldav.icloud.com/calendars/work",
  displayName: "Work",
};
export const HOME_CAL: CalendarRef = {
  url: "https://caldav.icloud.com/calendars/home",
  displayName: "Home",
};

const LONG_NOTES = "N".repeat(5000);

export function makeFakeCalDavClient(overrides?: Partial<CalDavClient>): {
  client: CalDavClient;
  putCalls: { cal: CalendarRef; uid: string; ics: string }[];
  deleteCalls: string[];
} {
  const putCalls: { cal: CalendarRef; uid: string; ics: string }[] = [];
  const deleteCalls: string[] = [];

  const client: CalDavClient = {
    listCalendars: async () => [WORK_CAL, HOME_CAL],
    knownCalendars: () => [WORK_CAL, HOME_CAL],
    listEvents: async (cal) => {
      if (cal.displayName === "Work") {
        return [
          {
            href: "/calendars/work/event1.ics",
            event: {
              uid: "event-1",
              recurrenceId: null,
              summary: "Standup",
              description: LONG_NOTES,
              location: "Room 4",
              start: "20260601T090000Z",
              end: "20260601T091500Z",
              allDay: false,
              status: "CONFIRMED",
              organizer: "boss@icloud.com",
              attendees: ["a@icloud.com", "b@icloud.com"],
              rrule: null,
              dtstamp: "20260601T000000Z",
            },
          },
        ];
      }
      if (cal.displayName === "Home") {
        return [
          {
            href: "/calendars/home/event2.ics",
            event: {
              uid: "event-2",
              recurrenceId: null,
              summary: "Dinner",
              description: "Family dinner",
              location: null,
              start: "20260601T190000Z",
              end: "20260601T210000Z",
              allDay: false,
              status: null,
              organizer: null,
              attendees: ["sister@example.com"],
              rrule: null,
              dtstamp: "20260601T000000Z",
            },
          },
        ];
      }
      return [];
    },
    putEvent: async (cal, uid, ics) => {
      putCalls.push({ cal, uid, ics });
      return { href: `/calendars/${cal.displayName.toLowerCase()}/${uid}.ics` };
    },
    deleteEvent: async (href) => {
      deleteCalls.push(href);
    },
    ...overrides,
  };

  return { client, putCalls, deleteCalls };
}
