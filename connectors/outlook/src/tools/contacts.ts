/** Contact list and lookup tools. */

import { z } from "zod";
import { outlookToolShouldRegister } from "../tool-scope-policy.ts";
import type { OutlookRegistrars } from "./registrars.ts";

export function registerContactTools(kit: OutlookRegistrars): void {
  const { grantedOutlookScopes, registerOutlookTool } = kit;

  const outlookContactListArgs = z.object({
    top: z.number().int().min(1).max(200).optional(),
    skip: z.number().int().min(0).optional(),
    nextLink: z.url().optional(),
  });

  if (outlookToolShouldRegister("outlook_contact_list", grantedOutlookScopes)) {
    registerOutlookTool(
      "outlook_contact_list",
      "List contacts from the default folder.",
      outlookContactListArgs,
      (data) => {
        if (data.nextLink !== undefined && data.nextLink !== "") {
          return data.nextLink;
        }
        const top = data.top ?? 50;
        const skip = data.skip ?? 0;
        return `/me/contacts?$top=${String(top)}&$skip=${String(skip)}`;
      },
    );
  }

  const outlookContactGetArgs = z.object({
    contactId: z.string().min(1),
  });

  if (outlookToolShouldRegister("outlook_contact_get", grantedOutlookScopes)) {
    registerOutlookTool(
      "outlook_contact_get",
      "Get a single contact by id.",
      outlookContactGetArgs,
      (data) => `/me/contacts/${encodeURIComponent(data.contactId)}`,
    );
  }
}
