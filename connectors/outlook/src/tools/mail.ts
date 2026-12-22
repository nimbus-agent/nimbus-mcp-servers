/** Mail tools: folders, list, read, send and draft. */

import { z } from "zod";
import { headerLine } from "../../../../shared/header-safe.ts";
import { mailSendConsent } from "../../../../shared/imap-tool-kit.ts";
import { recipientScopeTargets } from "../../../../shared/mail-recipients.ts";
import { mcpJsonResult, requireProcessEnv } from "../../../../shared/mcp-tool-kit.ts";
import { outlookToolShouldRegister } from "../tool-scope-policy.ts";
import { GRAPH, graphMessage, graphRequest } from "./graph.ts";
import type { OutlookRegistrars } from "./registrars.ts";

export function registerMailTools(kit: OutlookRegistrars): void {
  const { grantedOutlookScopes, registerOutlookTool, registerWriteTool } = kit;

  const outlookMailFoldersArgs = z.object({
    top: z.number().int().min(1).max(200).optional(),
    nextLink: z.url().optional(),
  });

  if (outlookToolShouldRegister("outlook_mail_folders", grantedOutlookScopes)) {
    registerOutlookTool(
      "outlook_mail_folders",
      "List mail folders (pagination via nextLink).",
      outlookMailFoldersArgs,
      (data) => {
        if (data.nextLink !== undefined && data.nextLink !== "") {
          return data.nextLink;
        }
        const top = data.top ?? 50;
        return `/me/mailFolders?$top=${String(top)}`;
      },
    );
  }

  const outlookMailListArgs = z.object({
    folderId: z.string().min(1).optional(),
    top: z.number().int().min(1).max(100).optional(),
    skip: z.number().int().min(0).optional(),
    nextLink: z.url().optional(),
    filter: z.string().max(500).optional(),
  });

  if (outlookToolShouldRegister("outlook_mail_list", grantedOutlookScopes)) {
    registerOutlookTool(
      "outlook_mail_list",
      "List mail messages (default folder inbox if folderId omitted). Pagination via nextLink.",
      outlookMailListArgs,
      (data) => {
        if (data.nextLink !== undefined && data.nextLink !== "") {
          return data.nextLink;
        }
        const top = data.top ?? 25;
        const fid = data.folderId !== undefined && data.folderId !== "" ? data.folderId : "inbox";
        const skip = data.skip ?? 0;
        const path = `/me/mailFolders/${encodeURIComponent(fid)}/messages`;
        const u = new URL(`${GRAPH}${path}`);
        u.searchParams.set("$top", String(top));
        u.searchParams.set("$skip", String(skip));
        u.searchParams.set(
          "$select",
          "id,subject,bodyPreview,receivedDateTime,lastModifiedDateTime,hasAttachments,webLink",
        );
        if (data.filter !== undefined && data.filter !== "") {
          u.searchParams.set("$filter", data.filter);
        }
        // Relative to GRAPH, like every other tool here: the fetcher prefixes the base, which
        // already ends in /v1.0, so returning `u.pathname` requested /v1.0/v1.0/me/….
        return `${path}${u.search}`;
      },
    );
  }

  const outlookMailReadArgs = z.object({
    messageId: z.string().min(1),
  });

  if (outlookToolShouldRegister("outlook_mail_read", grantedOutlookScopes)) {
    registerOutlookTool(
      "outlook_mail_read",
      "Read a single message (body, headers, attachments metadata).",
      outlookMailReadArgs,
      (data) => `/me/messages/${encodeURIComponent(data.messageId)}?$expand=attachments`,
    );
  }

  const outlookMailSendArgs = z.object({
    to: headerLine({ min: 1, max: 2000 }),
    subject: headerLine({ min: 1, max: 500 }),
    body: z.string().min(1).max(1_000_000),
    contentType: z.enum(["text", "html"]).optional(),
    cc: headerLine({ max: 2000 }).optional(),
  });

  if (outlookToolShouldRegister("outlook_mail_send", grantedOutlookScopes)) {
    registerWriteTool(
      "outlook_mail_send",
      mailSendConsent("outlook.mail.send"),
      "Send an email via Microsoft Graph. Requires Gateway HITL email.send.",
      outlookMailSendArgs,
      async (data) => {
        const token = requireProcessEnv("MICROSOFT_OAUTH_ACCESS_TOKEN");
        const r = await graphRequest(token, "/me/sendMail", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message: graphMessage(data), saveToSentItems: true }),
        });
        if (!r.ok) {
          throw new Error(`Graph ${String(r.status)}: ${r.text.slice(0, 200)}`);
        }
        return mcpJsonResult({ ok: true });
      },
    );
  }

  const outlookDraftCreateArgs = outlookMailSendArgs.extend({
    bcc: headerLine({ max: 2000 }).optional(),
  });

  if (outlookToolShouldRegister("outlook_draft_create", grantedOutlookScopes)) {
    registerWriteTool(
      "outlook_draft_create",
      {
        mutates: "outlook.draft.create",
        // The draft sits in Drafts until the owner deletes or sends it, and nothing is sent.
        recoverable: true,
        scopeTargetOf: (p) => ({ kind: "recipient", value: p.to }),
        scopeTargetsOf: recipientScopeTargets,
      },
      "Save an email as a DRAFT in the owner's Drafts folder via Microsoft Graph; it is not sent, and the owner reviews and sends it from Outlook.",
      outlookDraftCreateArgs,
      async (data) => {
        const token = requireProcessEnv("MICROSOFT_OAUTH_ACCESS_TOKEN");
        const r = await graphRequest(token, "/me/messages", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(graphMessage(data)),
        });
        if (!r.ok) {
          throw new Error(`Graph ${String(r.status)}: ${r.text.slice(0, 200)}`);
        }
        const created = r.json as { id?: unknown; webLink?: unknown } | null;
        return mcpJsonResult({ id: created?.id, webLink: created?.webLink });
      },
    );
  }
}
