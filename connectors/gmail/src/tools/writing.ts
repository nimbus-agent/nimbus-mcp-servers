/** Drafting, sending and archiving. */

import { z } from "zod";
import { emailToolSchemas, mailSendConsent } from "../../../../shared/imap-tool-kit.ts";
import { recipientScopeTargets } from "../../../../shared/mail-recipients.ts";
import { gmailToolShouldRegister, parseGoogleOAuthScopesFromEnv } from "../tool-scope-policy.ts";
import { GMAIL_BASE, jsonPost, rawMessage } from "./api.ts";
import type { GmailRegistrars } from "./registrars.ts";

export function registerWriteTools(kit: GmailRegistrars): void {
  const { registerGmailWriteTool } = kit;

  registerGmailWriteTool(
    "gmail_draft_create",
    {
      mutates: "gmail.draft.create",
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "recipient", value: p.to }),
      scopeTargetsOf: recipientScopeTargets,
    },
    "Create a Gmail draft. Requires Gateway HITL email.draft.create.",
    emailToolSchemas.sendArgs,
    () => `${GMAIL_BASE}/drafts`,
    (data) => jsonPost({ message: { raw: rawMessage(data) } }),
  );

  const gmailDraftSendArgs = z.object({
    draftId: z.string().min(1),
  });

  registerGmailWriteTool(
    "gmail_draft_send",
    {
      mutates: "gmail.draft.send",
      recoverable: false,
      capturePreState: (p) => Promise.resolve({ draftId: p.draftId }),
      scopeTargetOf: (p) => ({ kind: "draft", value: p.draftId }),
    },
    "Send an existing Gmail draft by id. Requires Gateway HITL email.draft.send.",
    gmailDraftSendArgs,
    () => `${GMAIL_BASE}/drafts/send`,
    (data) => jsonPost({ id: data.draftId }),
  );

  registerGmailWriteTool(
    "gmail_message_send",
    mailSendConsent("gmail.message.send"),
    "Send a new Gmail message (not a draft). Requires Gateway HITL email.send.",
    emailToolSchemas.sendArgs,
    () => `${GMAIL_BASE}/messages/send`,
    (data) => jsonPost({ raw: rawMessage(data) }),
  );

  // Registered only when the token holds `gmail.modify` (or the full-mailbox scope): the default
  // grant is read + compose, and a fresh `nimbus connector auth gmail` is what adds it.
  if (gmailToolShouldRegister("gmail_thread_archive", parseGoogleOAuthScopesFromEnv())) {
    const gmailThreadArchiveArgs = z.object({
      // Gmail thread ids are hex; anything else is refused before any request.
      threadId: z.string().regex(/^[A-Za-z0-9]{1,64}$/, "threadId must be a Gmail thread id"),
    });

    registerGmailWriteTool(
      "gmail_thread_archive",
      {
        mutates: "gmail.thread.archive",
        recoverable: true,
        scopeTargetOf: (p) => ({ kind: "thread", value: p.threadId }),
      },
      "Archive a Gmail thread: remove it from the inbox (every message keeps its other labels; nothing is deleted). Requires Gateway HITL gmail.thread.archive.",
      gmailThreadArchiveArgs,
      (data) => `${GMAIL_BASE}/threads/${encodeURIComponent(data.threadId)}/modify`,
      () => jsonPost({ removeLabelIds: ["INBOX"] }),
    );
  }
}
