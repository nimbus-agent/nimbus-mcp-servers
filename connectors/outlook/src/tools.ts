import type { ConsentServer } from "../../../shared/consent-kit.ts";
import { registerCalendarTools } from "./tools/calendar.ts";
import { registerContactTools } from "./tools/contacts.ts";
import { registerMailTools } from "./tools/mail.ts";
import { createOutlookRegistrars } from "./tools/registrars.ts";

/** Tool names exposed by this connector — for contract/introspection tests. */
export const OUTLOOK_TOOL_NAMES = [
  "outlook_mail_folders",
  "outlook_mail_list",
  "outlook_mail_read",
  "outlook_mail_send",
  "outlook_draft_create",
  "outlook_calendar_list",
  "outlook_calendar_get",
  "outlook_calendar_create",
  "outlook_calendar_delete",
  "outlook_contact_list",
  "outlook_contact_get",
] as const;

export function registerOutlookTools(
  server: ConsentServer & { tool: (...args: never) => unknown },
): void {
  const kit = createOutlookRegistrars(server);
  registerMailTools(kit);
  registerCalendarTools(kit);
  registerContactTools(kit);
}
