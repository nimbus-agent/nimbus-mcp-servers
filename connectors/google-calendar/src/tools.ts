import { type ConsentServer, createWriteToolRegistrar } from "../../../shared/consent-kit.ts";
import {
  createRegisterSimpleTool,
  createZodToolRegistrar,
  mcpJsonResult,
  requireProcessEnv,
} from "../../../shared/mcp-tool-kit.ts";
import {
  makeRestToolRegistrar,
  makeRestWriteToolRegistrar,
} from "../../../shared/rest-tool-kit.ts";
import { calendarWritesAllowed, parseGoogleOAuthScopesFromEnv } from "./tool-scope-policy.ts";
import { calendarFetch, SERVICE_LABEL, SNIPPET_MAX, TOKEN_ENV } from "./tools/api.ts";
import {
  calendarListArgs,
  type EventDeleteArgs,
  eventCreateArgs,
  eventDeleteArgs,
  eventGetArgs,
  eventListArgs,
  eventUpdateArgs,
} from "./tools/args.ts";
import {
  calendarTarget,
  capturedEvent,
  createBody,
  createProblem,
  EXACT_ID_TEXT,
  jsonInit,
  SEND_UPDATES_TEXT,
  updateBody,
  updateProblem,
  withSendUpdates,
} from "./tools/event-bodies.ts";
import { calendarListPath, eventListPath, eventPath, eventsPath } from "./tools/paths.ts";

export function registerGoogleCalendarTools(
  server: ConsentServer & { tool: (...args: never) => unknown },
): void {
  const reg = createZodToolRegistrar(createRegisterSimpleTool(server));

  const calendarRest = {
    tokenEnv: TOKEN_ENV,
    serviceLabel: SERVICE_LABEL,
    fetch: calendarFetch,
    snippetMax: SNIPPET_MAX,
  } as const;

  const registerCalendarTool = makeRestToolRegistrar({ registrar: reg, ...calendarRest });

  registerCalendarTool(
    "gcal_calendar_list",
    "List the calendars the user can see (id, summary, accessRole, timeZone). One page; pass pageToken for the next.",
    calendarListArgs,
    calendarListPath,
  );

  registerCalendarTool(
    "gcal_event_list",
    "List events in a calendar between timeMin and timeMax (RFC 3339 with offset), recurring events expanded, ordered by start. One page of up to 250; pass pageToken for the next. calendarId defaults to primary.",
    eventListArgs,
    eventListPath,
  );

  registerCalendarTool(
    "gcal_event_get",
    "Get one calendar event by id (summary, start, end, attendees, location). calendarId defaults to primary.",
    eventGetArgs,
    eventPath,
  );

  // The writes register only for a token holding a calendar write scope: the connector's original
  // grant is calendar.readonly, and a read-only token must not list a write it cannot perform.
  if (!calendarWritesAllowed(parseGoogleOAuthScopesFromEnv())) return;

  /**
   * Every MUTATING calendar tool goes through here. Outside the gateway this adds the consent
   * gate, the write-scope allow-list, the mutation budget and the audit record; inside the gateway
   * it is a pass-through, because the gateway is the gate there.
   */
  const registerWriteTool = createWriteToolRegistrar(server, {
    connector: "google-calendar",
    scopeEnv: "NIMBUS_MCP_GOOGLE_CALENDAR_WRITE_SCOPE",
    scopeKinds: ["calendar"],
  });

  const registerCalendarWriteTool = makeRestWriteToolRegistrar({
    registerWriteTool,
    ...calendarRest,
  });

  registerCalendarWriteTool(
    "gcal_event_create",
    {
      mutates: "google_calendar.event.create",
      // Its inverse is gcal_event_delete of the id it returns.
      recoverable: true,
      scopeTargetOf: calendarTarget,
      refuseBefore: createProblem,
    },
    `Create an event in a calendar (calendarId defaults to primary). start and end are both { dateTime: RFC 3339 with offset, timeZone?: IANA name } for a timed event, or both { date: YYYY-MM-DD } for an all-day one, and end must be after start; an all-day end date is exclusive, so a one-day event on 2026-12-01 ends on 2026-12-02. Optional description, location, attendees (guest emails) and recurrence (RRULE:, EXRULE:, RDATE or EXDATE lines, RDATE and EXDATE optionally with TZID or VALUE parameters; a recurring timed event needs timeZone on both ends). No Meet link is added. ${SEND_UPDATES_TEXT}`,
    eventCreateArgs,
    (args) => withSendUpdates(eventsPath(args.calendarId), args.sendUpdates),
    (args) => {
      const problem = createProblem(args);
      if (problem !== undefined) throw new Error(problem);
      return jsonInit("POST", createBody(args));
    },
  );

  registerCalendarWriteTool(
    "gcal_event_update",
    {
      mutates: "google_calendar.event.update",
      // An edit overwrites fields; its inverse needs the old values, so capture them first.
      recoverable: false,
      capturePreState: capturedEvent,
      scopeTargetOf: calendarTarget,
      refuseBefore: updateProblem,
    },
    `Change an event: only the fields given change, and at least one of summary, description, location, start and end, attendees, recurrence is required. start and end are given together, with gcal_event_create's rules. Adding recurrence to a timed event without a timeZone fails at Google, so give start and end with timeZone then. attendees REPLACES the whole guest list: anyone not named is removed, and [] removes every guest. ${EXACT_ID_TEXT} ${SEND_UPDATES_TEXT}`,
    eventUpdateArgs,
    (args) => withSendUpdates(eventPath(args), args.sendUpdates),
    (args) => {
      const problem = updateProblem(args);
      if (problem !== undefined) throw new Error(problem);
      return jsonInit("PATCH", updateBody(args));
    },
  );

  registerWriteTool(
    "gcal_event_delete",
    {
      mutates: "google_calendar.event.delete",
      // The API has no undelete, so the event is captured first.
      recoverable: false,
      capturePreState: capturedEvent,
      scopeTargetOf: calendarTarget,
    },
    `Delete an event. ${EXACT_ID_TEXT} ${SEND_UPDATES_TEXT} An event that was already deleted is reported as alreadyDeleted, not as deleted.`,
    eventDeleteArgs,
    async (args: EventDeleteArgs) => {
      const token = requireProcessEnv(TOKEN_ENV);
      const res = await calendarFetch(token, withSendUpdates(eventPath(args), args.sendUpdates), {
        method: "DELETE",
      });
      const calendarId = args.calendarId ?? "primary";
      if (res.status === 410) {
        return mcpJsonResult({
          deleted: false,
          alreadyDeleted: true,
          calendarId,
          eventId: args.eventId,
          message:
            "Google Calendar answered 410 Gone: the event was already deleted, so this call deleted nothing",
        });
      }
      if (!res.ok) {
        throw new Error(
          `${SERVICE_LABEL} ${String(res.status)}: ${res.text.slice(0, SNIPPET_MAX)}`,
        );
      }
      return mcpJsonResult({ deleted: true, calendarId, eventId: args.eventId });
    },
  );
}
