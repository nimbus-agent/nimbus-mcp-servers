/** The request paths the calendar read and write tools use. */

import type { z } from "zod";
import type { calendarListArgs, eventListArgs } from "./args.ts";

export function calendarListPath(args: z.infer<typeof calendarListArgs>): string {
  const query = new URLSearchParams({ maxResults: String(args.maxResults ?? 100) });
  if (args.pageToken !== undefined) {
    query.set("pageToken", args.pageToken);
  }
  return `/users/me/calendarList?${query.toString()}`;
}

export function eventsPath(calendarId: string | undefined): string {
  return `/calendars/${encodeURIComponent(calendarId ?? "primary")}/events`;
}

export function eventPath(args: { calendarId?: string | undefined; eventId: string }): string {
  return `${eventsPath(args.calendarId)}/${encodeURIComponent(args.eventId)}`;
}

/** Recurring events are expanded (`singleEvents`), so each result is one occurrence in the window. */
export function eventListPath(args: z.infer<typeof eventListArgs>): string {
  const query = new URLSearchParams({
    singleEvents: "true",
    orderBy: "startTime",
    timeMin: args.timeMin,
    timeMax: args.timeMax,
    maxResults: String(args.maxResults ?? 50),
  });
  if (args.pageToken !== undefined) {
    query.set("pageToken", args.pageToken);
  }
  return `${eventsPath(args.calendarId)}?${query.toString()}`;
}
