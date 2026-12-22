// Apple Calendar tools, read and write, over an injected CalDavClient.

import type { ConsentServer, WriteToolRegistrar } from "../../../shared/consent-kit.ts";
import type { CalDavClient } from "./caldav-core.ts";
import type { CalendarToolConfig } from "./calendar-tools/config.ts";
import { registerEventReadTools } from "./calendar-tools/reading.ts";
import { createAppleCalendarRegistrars } from "./calendar-tools/registrars.ts";
import { registerEventWriteTools } from "./calendar-tools/writing.ts";

export {
  hasControlCharacter,
  hasWhitespaceOrControl,
  ICLOUD_ATTENDEE_REFUSAL,
  ICLOUD_TEXT_REFUSAL,
  ICLOUD_TIME_REFUSAL,
  ICLOUD_UID_REFUSAL,
} from "./calendar-tools/args.ts";
export type { CalendarToolConfig } from "./calendar-tools/config.ts";
export { APPLE_WRITE_SCOPE } from "./calendar-tools/config.ts";

// ---------------------------------------------------------------------------
// registerAppleCalendarTools
// ---------------------------------------------------------------------------

/**
 * Register the three iCloud Calendar tools onto an MCP server.
 *
 * @param server  - The MCP server instance.
 * @param options - Injected dependencies: the CalDAV client, a `now` factory
 *                  (returns the current UTC timestamp in iCalendar DTSTAMP
 *                  format, e.g. "20260601T090000Z"), optional config, and the
 *                  write registrar to share with the connector's mail writes
 *                  (built from {@link APPLE_WRITE_SCOPE} when omitted).
 */
export function registerAppleCalendarTools(
  // Widened: the consent kit needs the real server surface, not just the `.tool` shim.
  server: ConsentServer & { tool: (...args: never) => unknown },
  options: {
    calendar: CalDavClient;
    now: () => string;
    config?: CalendarToolConfig | undefined;
    registerWriteTool?: WriteToolRegistrar | undefined;
  },
): void {
  const kit = createAppleCalendarRegistrars(server, options);
  registerEventReadTools(kit);
  registerEventWriteTools(kit);
}

// Re-export the types needed by tests and tools.ts
export type { CalDavClient, CalendarRef } from "./caldav-core.ts";
