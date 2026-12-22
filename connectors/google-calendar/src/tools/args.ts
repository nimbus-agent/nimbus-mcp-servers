/** What each calendar tool accepts, recurrence and time zones included. */

import { z } from "zod";

/** The most the API returns per page for both lists. Larger values are refused, not clamped. */
const MAX_PAGE = 250;
const MAX_ATTENDEES = 100;
const MAX_RECURRENCE_LINES = 10;

/** An id that becomes a path segment: bounded, and never a dot segment a URL parser would resolve. */
function pathId(max: number) {
  return z
    .string()
    .min(1)
    .max(max)
    .refine((value) => value !== "." && value !== "..", "must not be a dot segment");
}

/** RFC 3339 with an explicit offset or Z: the API reads an offset-less time in an unstated zone. */
const rfc3339 = z.iso.datetime({ offset: true });

const pageSize = z.number().int().min(1).max(MAX_PAGE);

export const calendarListArgs = z.object({
  maxResults: pageSize.optional(),
  pageToken: z.string().min(1).max(2048).optional(),
});

export const eventListArgs = z
  .object({
    calendarId: pathId(256).optional(),
    timeMin: rfc3339,
    timeMax: rfc3339,
    maxResults: pageSize.optional(),
    pageToken: z.string().min(1).max(2048).optional(),
  })
  .refine((a) => Date.parse(a.timeMax) > Date.parse(a.timeMin), {
    message: "timeMax must be after timeMin",
    path: ["timeMax"],
  });

export const eventGetArgs = z.object({
  calendarId: pathId(256).optional(),
  eventId: pathId(1024),
});

// ---------------------------------------------------------------------------------------------
// Write arguments
// ---------------------------------------------------------------------------------------------

/** A zone name the runtime knows: `Europe/Berlin`, `UTC`. An offset such as `+02:00` is not one. */
function isIanaTimeZone(value: string): boolean {
  if (!/^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/.test(value)) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

const ianaTimeZone = z
  .string()
  .min(1)
  .max(64)
  .refine(isIanaTimeZone, "timeZone must be an IANA time zone name such as Europe/Berlin");

/** One end of an event: `{ dateTime, timeZone? }` (timed) or `{ date }` (all day), never both. */
const eventTime = z
  .strictObject({
    dateTime: rfc3339.optional(),
    timeZone: ianaTimeZone.optional(),
    date: z.iso.date().optional(),
  })
  .refine(
    (t) => (t.dateTime === undefined) !== (t.date === undefined),
    "give exactly one of dateTime (a timed event) or date (an all-day event)",
  )
  .refine(
    (t) => t.date === undefined || t.timeZone === undefined,
    "timeZone goes with dateTime, not with an all-day date",
  );

export type EventTime = z.infer<typeof eventTime>;

/** The characters a recurrence line may not hold: C0 and C1 controls, and the Unicode line separators. */
const RECURRENCE_CONTROL = String.raw`\u0000-\u001f\u007f-\u009f\u2028\u2029`;
/** RRULE or EXRULE: no parameters. */
const RULE_HEAD = /^(?:RRULE|EXRULE):/;
/** RDATE or EXDATE: optional `TZID=` and `VALUE=` parameters. The one colon ends the head, as no parameter holds one. */
const DATE_HEAD = new RegExp(
  `^(?:RDATE|EXDATE)(?:;(?:TZID=[^;:${RECURRENCE_CONTROL}]+|VALUE=(?:DATE|DATE-TIME|PERIOD)))*:`,
);
/** What follows the head: a value of at least one character, none of them a control. */
const RECURRENCE_VALUE = new RegExp(`^[^${RECURRENCE_CONTROL}]+$`);

function isRecurrenceLine(line: string): boolean {
  const head = RULE_HEAD.exec(line) ?? DATE_HEAD.exec(line);
  return head !== null && RECURRENCE_VALUE.test(line.slice(head[0].length));
}

/**
 * An RFC 5545 recurrence line Google accepts in `recurrence`: RRULE or EXRULE with a value and no
 * parameters, or RDATE or EXDATE with optional `TZID=` and `VALUE=DATE|DATE-TIME|PERIOD` parameters
 * (`EXDATE;TZID=Europe/Berlin:20261215T090000`). Any other parameter is refused. A line break is
 * refused first and by name: it would start another iCalendar property inside the line.
 */
const recurrenceLine = z
  .string()
  .max(1024)
  .refine((line) => !/[\r\n]/.test(line), "must not contain a line break")
  .refine(
    isRecurrenceLine,
    "must start with RRULE:, EXRULE:, RDATE or EXDATE (only RDATE and EXDATE take TZID or VALUE parameters) and hold no control character",
  );

const recurrence = z.array(recurrenceLine).min(1).max(MAX_RECURRENCE_LINES);

/** Guest emails. A repeat (ignoring case) is refused rather than silently merged. */
const attendees = z
  .array(z.email().max(254))
  .max(MAX_ATTENDEES)
  .refine(
    (list) => new Set(list.map((e) => e.toLowerCase())).size === list.length,
    "attendees must not name the same email twice",
  );

const sendUpdates = z.enum(["none", "externalOnly", "all"]).optional();

const summary = z.string().min(1).max(1024);
const description = z.string().max(8192);
const location = z.string().max(1024);

export const eventCreateArgs = z.object({
  calendarId: pathId(256).optional(),
  summary,
  description: description.optional(),
  location: location.optional(),
  start: eventTime,
  end: eventTime,
  attendees: attendees.optional(),
  recurrence: recurrence.optional(),
  sendUpdates,
});

export const eventUpdateArgs = z.object({
  calendarId: pathId(256).optional(),
  eventId: pathId(1024),
  summary: summary.optional(),
  description: description.optional(),
  location: location.optional(),
  start: eventTime.optional(),
  end: eventTime.optional(),
  attendees: attendees.optional(),
  recurrence: recurrence.optional(),
  sendUpdates,
});

export const eventDeleteArgs = z.object({
  calendarId: pathId(256).optional(),
  eventId: pathId(1024),
  sendUpdates,
});

export type EventCreateArgs = z.infer<typeof eventCreateArgs>;
export type EventUpdateArgs = z.infer<typeof eventUpdateArgs>;
export type EventDeleteArgs = z.infer<typeof eventDeleteArgs>;
