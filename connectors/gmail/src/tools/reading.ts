/** Listing and reading messages, threads and labels. */

import { z } from "zod";
import { GMAIL_BASE } from "./api.ts";
import type { GmailRegistrars } from "./registrars.ts";

export function registerReadTools(kit: GmailRegistrars): void {
  const { registerGmailTool } = kit;

  const gmailMessageListArgs = z.object({
    maxResults: z.number().int().min(1).max(100).optional(),
    pageToken: z.string().optional(),
    q: z.string().max(500).optional(),
    labelIds: z.array(z.string()).optional(),
    includeSpamTrash: z.boolean().optional(),
  });

  registerGmailTool(
    "gmail_message_list",
    "List Gmail message ids (metadata). Optional Gmail search query `q` (same syntax as Gmail UI).",
    gmailMessageListArgs,
    (data) => {
      const u = new URL(`${GMAIL_BASE}/messages`);
      u.searchParams.set("maxResults", String(data.maxResults ?? 25));
      if (data.pageToken !== undefined && data.pageToken !== "") {
        u.searchParams.set("pageToken", data.pageToken);
      }
      if (data.q !== undefined && data.q !== "") {
        u.searchParams.set("q", data.q);
      }
      if (data.labelIds !== undefined) {
        for (const lid of data.labelIds) {
          u.searchParams.append("labelIds", lid);
        }
      }
      if (data.includeSpamTrash === true) {
        u.searchParams.set("includeSpamTrash", "true");
      }
      return u.toString();
    },
  );

  const gmailMessageReadArgs = z.object({
    messageId: z.string().min(1),
    format: z.enum(["minimal", "full", "metadata", "raw"]).optional(),
  });

  registerGmailTool(
    "gmail_message_read",
    "Read a single Gmail message (format minimal | metadata | full | raw).",
    gmailMessageReadArgs,
    (data) => {
      const fmt = data.format ?? "metadata";
      const u = new URL(`${GMAIL_BASE}/messages/${encodeURIComponent(data.messageId)}`);
      u.searchParams.set("format", fmt);
      if (fmt === "metadata") {
        u.searchParams.append("metadataHeaders", "Subject");
        u.searchParams.append("metadataHeaders", "From");
        u.searchParams.append("metadataHeaders", "To");
        u.searchParams.append("metadataHeaders", "Date");
      }
      return u.toString();
    },
  );

  const gmailThreadReadArgs = z.object({
    threadId: z.string().min(1),
    format: z.enum(["minimal", "full", "metadata"]).optional(),
  });

  registerGmailTool(
    "gmail_thread_read",
    "Read a Gmail thread and its messages.",
    gmailThreadReadArgs,
    (data) => {
      const fmt = data.format ?? "metadata";
      const u = new URL(`${GMAIL_BASE}/threads/${encodeURIComponent(data.threadId)}`);
      u.searchParams.set("format", fmt);
      return u.toString();
    },
  );

  const gmailLabelListArgs = z.object({});

  registerGmailTool(
    "gmail_label_list",
    "List all Gmail labels.",
    gmailLabelListArgs,
    () => `${GMAIL_BASE}/labels`,
  );
}
