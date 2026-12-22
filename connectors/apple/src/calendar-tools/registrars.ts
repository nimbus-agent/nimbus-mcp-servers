/** The calendar client, limits and registrars every Apple Calendar tool module registers against. */

import {
  type ConsentServer,
  createWriteToolRegistrar,
  type WriteToolRegistrar,
} from "../../../../shared/consent-kit.ts";
import { createRegisterSimpleTool } from "../../../../shared/mcp-tool-kit.ts";
import { type CalDavClient, calendarOwningHref } from "../caldav-core.ts";
import { APPLE_WRITE_SCOPE, type CalendarToolConfig, DEFAULT_MAX_INSTANCES } from "./config.ts";

export function createAppleCalendarRegistrars(
  server: ConsentServer & { tool: (...args: never) => unknown },
  options: {
    calendar: CalDavClient;
    now: () => string;
    config?: CalendarToolConfig | undefined;
    registerWriteTool?: WriteToolRegistrar | undefined;
  },
) {
  const { calendar, now, config } = options;

  const NOT_IN_YOUR_CALENDARS =
    "href is not in one of your calendars (apple_calendar_list refreshes the calendars known)";

  /** The display name of the calendar `href` lies under, per the last discovery, or undefined. */
  const owningCalendarName = (href: string): string | undefined =>
    calendarOwningHref(calendar.knownCalendars(), href)?.displayName;

  const maxInstances = config?.maxInstances ?? DEFAULT_MAX_INSTANCES;

  const registerSimpleTool = createRegisterSimpleTool(server);

  const registerWriteTool =
    options.registerWriteTool ?? createWriteToolRegistrar(server, APPLE_WRITE_SCOPE);

  return {
    NOT_IN_YOUR_CALENDARS,
    calendar,
    config,
    maxInstances,
    now,
    owningCalendarName,
    registerSimpleTool,
    registerWriteTool,
  };
}

export type AppleCalendarRegistrars = ReturnType<typeof createAppleCalendarRegistrars>;
