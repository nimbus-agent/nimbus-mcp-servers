/** Microsoft Graph requests and the message shape mail tools send. */

import { resolveUrlWithBase } from "../../../../shared/fetch-bearer-json.ts";
import { guardedBearerJson } from "../../../../shared/guarded-bearer-json.ts";
import { mailAddresses } from "../../../../shared/mail-recipients.ts";

/**
 * nimbus-connector outlook — Microsoft Graph mail, calendar, contacts (read + guarded writes).
 * Access token is injected as MICROSOFT_OAUTH_ACCESS_TOKEN (never logged).
 * Optional `MICROSOFT_OAUTH_SCOPES` (space-separated) gates which tools register; the Gateway
 * audit-ignore-next-line D11-vault-key (JSDoc reference, not vault-key construction)
 * sets it from `microsoft.oauth` JSON when `scopes` is present.
 * Send / calendar mutations require Gateway HITL (email.send, calendar.event.create | delete).
 */

export const GRAPH = "https://graph.microsoft.com/v1.0";

export function graphRequest(
  token: string,
  pathOrUrl: string,
  init?: RequestInit,
): Promise<{ ok: boolean; status: number; json: unknown; text: string }> {
  // `resolveUrlWithBase` is the same chokepoint `makeRestFetcher` used: a next-page link may name
  // only the Graph origin. The request itself is guarded, so a 3xx can neither carry the token to
  // another origin nor replay a write, and a hung request times out.
  return guardedBearerJson("Graph", resolveUrlWithBase(GRAPH, pathOrUrl), token, init);
}

/**
 * `a@x, ,b@y` as Graph recipients, empty entries dropped. Split by the same parser the write
 * scope checks with (`mailAddresses`), so Graph is handed exactly the addresses that were checked:
 * a plain split on "," cut `"Lovelace, Ada" <ada@x>` in two.
 */
function graphRecipients(list: string): { emailAddress: { address: string } }[] {
  return mailAddresses(list).map((address) => ({ emailAddress: { address } }));
}

/** What `outlook_mail_send` and `outlook_draft_create` both build the message from. */
interface MailFields {
  readonly to: string;
  readonly subject: string;
  readonly body: string;
  readonly contentType?: "text" | "html" | undefined;
  readonly cc?: string | undefined;
  readonly bcc?: string | undefined;
}

/**
 * The Graph `message` resource: the body of `POST /me/messages` (a draft) and the `message` member
 * of `POST /me/sendMail`. cc and bcc are left out when absent or empty.
 */
export function graphMessage(data: MailFields): Record<string, unknown> {
  const message: Record<string, unknown> = {
    subject: data.subject,
    body: {
      contentType: (data.contentType ?? "text") === "html" ? "HTML" : "Text",
      content: data.body,
    },
    toRecipients: graphRecipients(data.to),
  };
  if (data.cc !== undefined && data.cc !== "") {
    message["ccRecipients"] = graphRecipients(data.cc);
  }
  if (data.bcc !== undefined && data.bcc !== "") {
    message["bccRecipients"] = graphRecipients(data.bcc);
  }
  return message;
}
