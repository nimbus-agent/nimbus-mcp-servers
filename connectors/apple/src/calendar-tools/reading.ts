/** Listing events and reading one. */

import { mcpJsonResult } from "../../../../shared/mcp-tool-kit.ts";
import { capPreview } from "../apple-mail-core.ts";
import { clampInstances, selectCalendars } from "../caldav-core.ts";
import { deleteArgs, listArgs } from "./args.ts";
import type { AppleCalendarRegistrars } from "./registrars.ts";

// ---------------------------------------------------------------------------
// ViewEvent — the shape returned to the LLM
// ---------------------------------------------------------------------------

interface ViewEvent {
  href: string;
  uid: string;
  summary: string | null;
  start: string | null;
  end: string | null;
  allDay: boolean;
  location: string | null;
  organizer: string | null;
  status: string | null;
  attendees: readonly string[];
  rrule: string | null;
  notes: string;
  calendar: string;
}

export function registerEventReadTools(kit: AppleCalendarRegistrars): void {
  const { calendar, config, maxInstances, registerSimpleTool } = kit;

  // -------------------------------------------------------------------------
  // apple_calendar_list
  // -------------------------------------------------------------------------

  registerSimpleTool(
    "apple_calendar_list",
    "List events across iCloud Calendar within a UTC time window. Returns event summaries, start/end times, location, organizer, attendee emails, and a <=2000-char notes preview. NEVER returns full event descriptions beyond the capped preview.",
    listArgs.shape,
    async (args: unknown) => {
      const parsed = listArgs.safeParse(args);
      if (!parsed.success) {
        throw new Error(parsed.error.message);
      }

      const window = { startUtc: parsed.data.startUtc, endUtc: parsed.data.endUtc };

      let allCals = await calendar.listCalendars();

      // Filter by caller-supplied single calendar name or global config
      if (parsed.data.calendar === undefined) {
        allCals = selectCalendars(allCals, {
          include: config?.include,
          exclude: config?.exclude,
        });
      } else {
        allCals = selectCalendars(allCals, { include: [parsed.data.calendar] });
      }

      const items: ViewEvent[] = [];

      for (const cal of allCals) {
        const rows = await calendar.listEvents(cal, window); // NOSONAR S9382: calendars are queried in order until maxInstances is reached — each clamp depends on how many events the earlier calendars returned, and a calendar past the cap is never queried at all.
        const clamped = clampInstances(rows, maxInstances - items.length);

        for (const { href, event } of clamped) {
          items.push({
            href,
            uid: event.uid,
            summary: event.summary,
            start: event.start,
            end: event.end,
            allDay: event.allDay,
            location: event.location,
            organizer: event.organizer,
            status: event.status,
            attendees: event.attendees,
            rrule: event.rrule,
            notes: capPreview(event.description ?? ""),
            calendar: cal.displayName,
          });
        }

        if (items.length >= maxInstances) {
          break;
        }
      }

      return mcpJsonResult({ items });
    },
  );

  // -------------------------------------------------------------------------
  // apple_calendar_event_get
  // -------------------------------------------------------------------------

  registerSimpleTool(
    "apple_calendar_event_get",
    "Get one iCloud Calendar event by its object href (as apple_calendar_list returns it), with its ETag. The href must be under one of your calendars. The before-state of apple_calendar_event_delete; same href.",
    deleteArgs.shape,
    async (args: unknown) => {
      const parsed = deleteArgs.safeParse(args);
      if (!parsed.success) {
        throw new Error(parsed.error.message);
      }
      const { calendar: calendarName, etag, event } = await calendar.getEvent(parsed.data.href);
      const view: ViewEvent & { etag: string | null } = {
        href: parsed.data.href,
        uid: event.uid,
        summary: event.summary,
        start: event.start,
        end: event.end,
        allDay: event.allDay,
        location: event.location,
        organizer: event.organizer,
        status: event.status,
        attendees: event.attendees,
        rrule: event.rrule,
        notes: capPreview(event.description ?? ""),
        calendar: calendarName,
        etag,
      };
      return mcpJsonResult(view);
    },
  );
}
