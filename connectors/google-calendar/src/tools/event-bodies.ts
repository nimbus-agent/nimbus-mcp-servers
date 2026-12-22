/** Turning tool arguments into event request bodies, and capturing an event before it changes. */

import { requireProcessEnv } from "../../../../shared/mcp-tool-kit.ts";
import { calendarFetch, TOKEN_ENV } from "./api.ts";
import type { EventCreateArgs, EventTime, EventUpdateArgs } from "./args.ts";
import { eventPath } from "./paths.ts";

/**
 * The cross-field rules for an event's times, as a refusal or `undefined`. A plain object schema
 * cannot carry them (the write registrar needs `.shape`), so this runs as `refuseBefore`
 * (standalone, before the prompt) and again in the handler (gateway mode skips `refuseBefore`).
 */
function timesProblem(
  start: EventTime | undefined,
  end: EventTime | undefined,
  recurring: boolean,
): string | undefined {
  if (start === undefined && end === undefined) return undefined;
  if (start === undefined || end === undefined) return "start and end must be given together";
  if ((start.date === undefined) !== (end.date === undefined)) {
    return "start and end must be the same kind: both dateTime (a timed event) or both date (an all-day event)";
  }
  if (start.date !== undefined && end.date !== undefined) {
    return end.date > start.date
      ? undefined
      : "end.date must be after start.date: Google's end date is exclusive, so a one-day event on 2026-12-01 ends on 2026-12-02";
  }
  if (Date.parse(end.dateTime ?? "") <= Date.parse(start.dateTime ?? "")) {
    return "end.dateTime must be after start.dateTime";
  }
  if (recurring && (start.timeZone === undefined || end.timeZone === undefined)) {
    return "a recurring timed event needs start.timeZone and end.timeZone (an IANA name such as Europe/Berlin): Google expands the recurrence in that zone";
  }
  return undefined;
}

export function createProblem(args: EventCreateArgs): string | undefined {
  return timesProblem(args.start, args.end, args.recurrence !== undefined);
}

export function updateProblem(args: EventUpdateArgs): string | undefined {
  const changes = [
    args.summary,
    args.description,
    args.location,
    args.start,
    args.end,
    args.attendees,
    args.recurrence,
  ];
  if (changes.every((field) => field === undefined)) {
    return "gcal_event_update needs at least one of summary, description, location, start and end, attendees, recurrence";
  }
  return timesProblem(args.start, args.end, args.recurrence !== undefined);
}

/** Who Google emails about the change. Always sent, so Google's own default never applies. */
export function withSendUpdates(path: string, value: EventCreateArgs["sendUpdates"]): string {
  return `${path}?${new URLSearchParams({ sendUpdates: value ?? "none" }).toString()}`;
}

/** An event time as created: only the kind given. */
function createdTime(t: EventTime): Record<string, string> {
  if (t.date !== undefined) return { date: t.date };
  return {
    dateTime: t.dateTime ?? "",
    ...(t.timeZone === undefined ? {} : { timeZone: t.timeZone }),
  };
}

/**
 * An event time as patched: the other kind is cleared explicitly, so moving a timed event to all
 * day (or back) cannot leave both `date` and `dateTime` on it, whether Google merges or replaces.
 */
function patchedTime(t: EventTime): Record<string, string | null> {
  if (t.date !== undefined) return { date: t.date, dateTime: null };
  return {
    dateTime: t.dateTime ?? "",
    date: null,
    ...(t.timeZone === undefined ? {} : { timeZone: t.timeZone }),
  };
}

function guestList(emails: readonly string[]): { email: string }[] {
  return emails.map((email) => ({ email }));
}

export function createBody(args: EventCreateArgs): Record<string, unknown> {
  return {
    summary: args.summary,
    ...(args.description === undefined ? {} : { description: args.description }),
    ...(args.location === undefined ? {} : { location: args.location }),
    start: createdTime(args.start),
    end: createdTime(args.end),
    ...(args.attendees === undefined ? {} : { attendees: guestList(args.attendees) }),
    ...(args.recurrence === undefined ? {} : { recurrence: args.recurrence }),
  };
}

/** Only the fields given: a PATCH leaves every other field as it is. */
export function updateBody(args: EventUpdateArgs): Record<string, unknown> {
  return {
    ...(args.summary === undefined ? {} : { summary: args.summary }),
    ...(args.description === undefined ? {} : { description: args.description }),
    ...(args.location === undefined ? {} : { location: args.location }),
    ...(args.start === undefined ? {} : { start: patchedTime(args.start) }),
    ...(args.end === undefined ? {} : { end: patchedTime(args.end) }),
    ...(args.attendees === undefined ? {} : { attendees: guestList(args.attendees) }),
    ...(args.recurrence === undefined ? {} : { recurrence: args.recurrence }),
  };
}

export function jsonInit(method: string, body: unknown): RequestInit {
  return { method, body: JSON.stringify(body) };
}

/** The event fields an inverse would need, as recorded before an update or a delete. */
const PRE_STATE_FIELDS = [
  "id",
  "status",
  "summary",
  "description",
  "location",
  "start",
  "end",
  "attendees",
  "recurrence",
  "recurringEventId",
] as const;

export async function capturedEvent(args: {
  calendarId?: string | undefined;
  eventId: string;
}): Promise<Record<string, unknown>> {
  const res = await calendarFetch(requireProcessEnv(TOKEN_ENV), eventPath(args));
  if (!res.ok || typeof res.json !== "object" || res.json === null) {
    return { resolved: false, status: res.status };
  }
  const event = res.json as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const field of PRE_STATE_FIELDS) {
    if (event[field] !== undefined) out[field] = event[field];
  }
  return out;
}

export function calendarTarget(args: { calendarId?: string | undefined }): {
  kind: string;
  value: string;
} {
  return { kind: "calendar", value: args.calendarId ?? "primary" };
}

export const SEND_UPDATES_TEXT =
  "sendUpdates is the notification policy Google is asked to follow: none (the default) asks it to send no notifications, though Google says some emails may still be sent and guests on other calendar systems may not see the change; externalOnly notifies only guests who do not use Google Calendar; all notifies every guest.";
export const EXACT_ID_TEXT =
  "It acts on exactly the eventId given: a recurring series' id affects every occurrence, an instance id (as gcal_event_list returns, since it expands recurring events) affects that one occurrence.";
