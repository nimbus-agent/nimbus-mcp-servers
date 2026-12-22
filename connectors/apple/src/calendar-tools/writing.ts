/** Creating and deleting events. */

import { buildVEvent } from "@nimbus-dev/sdk";
import { mcpJsonResult } from "../../../../shared/mcp-tool-kit.ts";
import { type CalendarRef, selectCalendars } from "../caldav-core.ts";
import { createArgs, deleteArgs } from "./args.ts";
import type { AppleCalendarRegistrars } from "./registrars.ts";

export function registerEventWriteTools(kit: AppleCalendarRegistrars): void {
  const { NOT_IN_YOUR_CALENDARS, calendar, config, now, owningCalendarName, registerWriteTool } =
    kit;

  // -------------------------------------------------------------------------
  // apple_calendar_event_create
  // -------------------------------------------------------------------------

  registerWriteTool(
    "apple_calendar_event_create",
    {
      mutates: "apple.calendar.event.create",
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "calendar", value: p.calendar ?? "default" }),
    },
    "Create a new event in iCloud Calendar via CalDAV PUT. start and end are UTC, in the form YYYYMMDDTHHMMSSZ (all-day and floating times are refused). summary, description, location and calendar may not contain a line break or other control character; uid, when given, is 1-200 of A-Z a-z 0-9 . _ @ -.",
    createArgs,
    async (parsedData) => {
      const parsed = { success: true as const, data: parsedData };

      // Resolve the target calendar
      let targetCal: CalendarRef | undefined;
      const allCals = await calendar.listCalendars();

      if (parsed.data.calendar === undefined) {
        const selected = selectCalendars(allCals, {
          include: config?.include,
          exclude: config?.exclude,
        });
        targetCal = selected[0];
        if (targetCal === undefined) {
          throw new Error("No calendar available to create the event in");
        }
      } else {
        targetCal = selectCalendars(allCals, { include: [parsed.data.calendar] })[0];
        if (targetCal === undefined) {
          throw new Error(`Calendar "${parsed.data.calendar}" not found`);
        }
      }

      // Capture a single timestamp so the derived UID and the DTSTAMP never
      // diverge (the injected now() returns a fresh value on each call).
      const stamp = now();
      // Determine UID: caller may supply one (for deterministic tests; Zod
      // rejects ""); otherwise derive from the captured stamp + summary to
      // avoid a non-pure Date.now().
      const uid =
        parsed.data.uid ??
        `nimbus-${stamp}-${parsed.data.summary.slice(0, 40).replace(/\s+/g, "-")}`;

      // Build the VEVENT ICS string
      const buildInput: {
        uid: string;
        summary: string;
        start: string;
        end: string;
        description?: string;
        location?: string;
        attendees?: readonly string[];
      } = {
        uid,
        summary: parsed.data.summary,
        start: parsed.data.start,
        end: parsed.data.end,
      };
      if (parsed.data.description !== undefined) {
        buildInput.description = parsed.data.description;
      }
      if (parsed.data.location !== undefined) {
        buildInput.location = parsed.data.location;
      }
      if (parsed.data.attendees !== undefined && parsed.data.attendees.length > 0) {
        buildInput.attendees = parsed.data.attendees;
      }

      const ics = buildVEvent(buildInput, stamp);

      // PUT the event to the CalDAV server
      const { href } = await calendar.putEvent(targetCal, uid, ics);

      return mcpJsonResult({ uid, href });
    },
  );

  // -------------------------------------------------------------------------
  // apple_calendar_event_delete
  // -------------------------------------------------------------------------

  registerWriteTool(
    "apple_calendar_event_delete",
    {
      mutates: "apple.calendar.event.delete",
      // A deleted CalDAV event is gone from the server; the href is all that identifies it
      // afterwards, so it IS the pre-state.
      recoverable: false,
      capturePreState: (p) => Promise.resolve({ href: p.href }),
      // Scoped by the NAME of the calendar the event is in, as create is. The scope check is
      // synchronous and runs before the prompt, so the calendar is read from the client's
      // discovery cache (no request); an href under none of them is refused before any prompt.
      scopeTargetOf: (p) => ({ kind: "calendar", value: owningCalendarName(p.href) ?? p.href }),
      refuseBefore: (p) =>
        owningCalendarName(p.href) === undefined ? NOT_IN_YOUR_CALENDARS : undefined,
    },
    "Delete an event from iCloud Calendar via CalDAV DELETE by href.",
    deleteArgs,
    async (parsedData) => {
      const parsed = { success: true as const, data: parsedData };

      await calendar.deleteEvent(parsed.data.href);

      return mcpJsonResult({ deleted: true });
    },
  );
}
