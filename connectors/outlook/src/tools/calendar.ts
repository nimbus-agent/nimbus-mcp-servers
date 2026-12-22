/** Calendar tools: list, read, create and delete events. */

import { z } from "zod";
import { headerLine } from "../../../../shared/header-safe.ts";
import { mcpJsonResult, requireProcessEnv } from "../../../../shared/mcp-tool-kit.ts";
import { outlookToolShouldRegister } from "../tool-scope-policy.ts";
import { graphRequest } from "./graph.ts";
import type { OutlookRegistrars } from "./registrars.ts";

export function registerCalendarTools(kit: OutlookRegistrars): void {
  const { grantedOutlookScopes, registerOutlookTool, registerOutlookWriteTool, registerWriteTool } =
    kit;

  const outlookCalendarListArgs = z.object({
    startDateTime: z.string().min(1),
    endDateTime: z.string().min(1),
    top: z.number().int().min(1).max(200).optional(),
    nextLink: z.url().optional(),
  });

  if (outlookToolShouldRegister("outlook_calendar_list", grantedOutlookScopes)) {
    registerOutlookTool(
      "outlook_calendar_list",
      "List calendar events in a time window (ISO 8601 startDateTime / endDateTime).",
      outlookCalendarListArgs,
      (data) => {
        if (data.nextLink !== undefined && data.nextLink !== "") {
          return data.nextLink;
        }
        const top = data.top ?? 50;
        const s = encodeURIComponent(data.startDateTime);
        const e = encodeURIComponent(data.endDateTime);
        return `/me/calendarView?startDateTime=${s}&endDateTime=${e}&$top=${String(top)}`;
      },
    );
  }

  const outlookCalendarGetArgs = z.object({
    eventId: z.string().min(1),
  });

  if (outlookToolShouldRegister("outlook_calendar_get", grantedOutlookScopes)) {
    registerOutlookTool(
      "outlook_calendar_get",
      "Get a single calendar event by id.",
      outlookCalendarGetArgs,
      (data) => `/me/events/${encodeURIComponent(data.eventId)}`,
    );
  }

  const outlookCalendarCreateArgs = z.object({
    subject: headerLine({ min: 1, max: 500 }),
    startDateTime: z.string().min(1),
    endDateTime: z.string().min(1),
    timeZone: z.string().min(1).max(100).optional(),
    body: z.string().max(50_000).optional(),
    attendees: headerLine({ max: 4000 }).optional(),
  });

  if (outlookToolShouldRegister("outlook_calendar_create", grantedOutlookScopes)) {
    registerOutlookWriteTool(
      "outlook_calendar_create",
      {
        mutates: "outlook.calendar.create",
        recoverable: true,
        scopeTargetOf: (p) => ({ kind: "calendar", value: p.subject }),
      },
      "Create a calendar event. Requires Gateway HITL calendar.event.create.",
      outlookCalendarCreateArgs,
      () => "/me/events",
      (data) => {
        const tz = data.timeZone ?? "UTC";
        const body: Record<string, unknown> = {
          subject: data.subject,
          start: { dateTime: data.startDateTime, timeZone: tz },
          end: { dateTime: data.endDateTime, timeZone: tz },
        };
        if (data.body !== undefined && data.body !== "") {
          body["body"] = { contentType: "Text", content: data.body };
        }
        if (data.attendees !== undefined && data.attendees !== "") {
          const addrs = data.attendees
            .split(",")
            .map((s) => s.trim())
            .filter((s) => s.length > 0);
          body["attendees"] = addrs.map((a) => ({
            emailAddress: { address: a },
            type: "required",
          }));
        }
        return {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        };
      },
    );
  }

  const outlookCalendarDeleteArgs = z.object({
    eventId: z.string().min(1),
  });

  if (outlookToolShouldRegister("outlook_calendar_delete", grantedOutlookScopes)) {
    registerWriteTool(
      "outlook_calendar_delete",
      {
        mutates: "outlook.calendar.delete",
        recoverable: false,
        capturePreState: (p) => Promise.resolve({ eventId: p.eventId }),
        scopeTargetOf: (p) => ({ kind: "calendar", value: p.eventId }),
      },
      "Delete a calendar event. Requires Gateway HITL calendar.event.delete.",
      outlookCalendarDeleteArgs,
      async (data) => {
        const token = requireProcessEnv("MICROSOFT_OAUTH_ACCESS_TOKEN");
        const r = await graphRequest(token, `/me/events/${encodeURIComponent(data.eventId)}`, {
          method: "DELETE",
        });
        if (!r.ok && r.status !== 204) {
          throw new Error(`Graph ${String(r.status)}: ${r.text.slice(0, 200)}`);
        }
        return mcpJsonResult({ ok: true });
      },
    );
  }
}
