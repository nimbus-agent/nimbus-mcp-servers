// Fixtures shared by the Google Calendar write tests.

import {
  type CapturedTools,
  captureTools,
  type FetchStub,
  withEnv,
} from "../../../scripts/connector-tool-harness.ts";
import { registerGoogleCalendarTools } from "../src/tools.ts";

export const API = "https://www.googleapis.com/calendar/v3";
export const FULL_SCOPE = "https://www.googleapis.com/auth/calendar";
export const TOKEN = "ya29.SECRET-calendar-token";

export const START = { dateTime: "2026-12-01T10:00:00+02:00", timeZone: "Europe/Berlin" };
export const END = { dateTime: "2026-12-01T11:00:00+02:00", timeZone: "Europe/Berlin" };
export const TIMED = { summary: "Planning", start: START, end: END };

export const NO_UPDATE =
  "gcal_event_update needs at least one of summary, description, location, start and end, attendees, recurrence";
export const TOGETHER = "start and end must be given together";
export const SAME_KIND =
  "start and end must be the same kind: both dateTime (a timed event) or both date (an all-day event)";
export const END_AFTER = "end.dateTime must be after start.dateTime";
export const RECURRING_ZONE =
  "a recurring timed event needs start.timeZone and end.timeZone (an IANA name such as Europe/Berlin): Google expands the recurrence in that zone";

export function log(stub: FetchStub): string[] {
  return stub.calls.map((c) => `${c.method} ${c.url}`);
}

/** The tools a gateway registers for a token holding `scopes`. */
export async function gatewayTools(scopes: string | undefined): Promise<CapturedTools> {
  return await withEnv({ GOOGLE_OAUTH_SCOPES: scopes }, () =>
    captureTools(registerGoogleCalendarTools),
  );
}
