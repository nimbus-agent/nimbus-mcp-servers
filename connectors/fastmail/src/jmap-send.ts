/** Sending mail over JMAP: find the identity and Drafts mailbox, then create the draft and submit it. */

import {
  asRecord,
  asString,
  CORE_CAPABILITY,
  MAIL_CAPABILITY,
  methodResponseArgs,
  type SendMailInput,
  type SendMailResult,
  SUBMISSION_CAPABILITY,
} from "./jmap-core.ts";

/** Parse a comma-separated address list (`Name <a@x>, b@y`) → JMAP address objects. */
export function parseAddressList(raw: string): Array<{ email: string }> {
  return raw
    .split(",")
    .map((part) => {
      // Extract the address inside `<...>` without a backtracking regex.
      const open = part.indexOf("<");
      const close = open === -1 ? -1 : part.indexOf(">", open + 1);
      const inner = open !== -1 && close !== -1 ? part.slice(open + 1, close) : part;
      return inner.trim();
    })
    .filter((email) => email !== "")
    .map((email) => ({ email }));
}

/** Send `input` from the account's first identity; `api` POSTs one JMAP request. */
export async function sendMail(
  api: (request: unknown) => Promise<unknown>,
  accountId: string,
  input: SendMailInput,
): Promise<SendMailResult> {
  // Round 1: discover the sending identity + the Drafts mailbox.
  const discovery = await api({
    using: [CORE_CAPABILITY, MAIL_CAPABILITY, SUBMISSION_CAPABILITY],
    methodCalls: [
      ["Identity/get", { accountId, ids: null }, "id"],
      ["Mailbox/query", { accountId, filter: { role: "drafts" } }, "mq"],
    ],
  });
  const identities = methodResponseArgs(discovery, "Identity/get")?.["list"];
  const identity = Array.isArray(identities) ? asRecord(identities[0]) : null;
  const identityId = identity === null ? null : asString(identity["id"]);
  const identityEmail = identity === null ? null : asString(identity["email"]);
  const mqIds = methodResponseArgs(discovery, "Mailbox/query")?.["ids"];
  const draftMailboxId = Array.isArray(mqIds) ? asString(mqIds[0]) : null;
  if (identityId === null || identityEmail === null || draftMailboxId === null) {
    throw new Error("JMAP send: could not resolve sending identity or Drafts mailbox");
  }

  // Round 2: create the draft email + submit it.
  const created = await api({
    using: [CORE_CAPABILITY, MAIL_CAPABILITY, SUBMISSION_CAPABILITY],
    methodCalls: [
      [
        "Email/set",
        {
          accountId,
          create: {
            draft: {
              mailboxIds: { [draftMailboxId]: true },
              keywords: { $draft: true, $seen: true },
              from: [{ email: identityEmail }],
              to: parseAddressList(input.to),
              ...(input.cc === undefined ? {} : { cc: parseAddressList(input.cc) }),
              ...(input.bcc === undefined ? {} : { bcc: parseAddressList(input.bcc) }),
              subject: input.subject,
              bodyStructure: { type: "text/plain", partId: "b" },
              bodyValues: { b: { value: input.body } },
            },
          },
        },
        "es",
      ],
      [
        "EmailSubmission/set",
        {
          accountId,
          create: { sub: { emailId: "#draft", identityId } },
        },
        "sub",
      ],
    ],
  });
  const emailCreated = asRecord(methodResponseArgs(created, "Email/set")?.["created"]);
  const emailId = emailCreated === null ? null : asString(asRecord(emailCreated["draft"])?.["id"]);
  const subCreated = asRecord(methodResponseArgs(created, "EmailSubmission/set")?.["created"]);
  const submissionId = subCreated === null ? null : asString(asRecord(subCreated["sub"])?.["id"]);
  return { emailId, submissionId };
}
