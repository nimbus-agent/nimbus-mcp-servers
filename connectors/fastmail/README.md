# Fastmail (JMAP) Connector

## What this is

Nimbus MCP connector for **Fastmail** over native **JMAP** (the Tier-4 EMAIL
connector class). It indexes the user's Fastmail mailbox as `fastmail:email`
items and can send mail behind a Human-in-the-Loop (HITL) consent gate. JMAP is
Fastmail's JSON-over-HTTPS protocol — more efficient than IMAP (one batched
request fetches the recent message list and all their headers at once).

By design this connector indexes **headers + a short plain-text body preview +
attachment metadata only**:

- **Headers** — subject, from, to/cc, received date, message-id (from the JMAP
  `Email/get` envelope properties).
- **Body preview** — a single capped (~2 KB / 2000 chars) plain-text excerpt.
  The JMAP fetch sets `maxBodyValueBytes`, so the server truncates the body
  value before it crosses the wire.
- **Attachment metadata** — filename, size, and mimetype (from the
  `attachments` body-part list).

It **never** downloads or parses attachment bytes and never fetches the full
message body. The attachment `blobId` download URL is never dereferenced.

## Install

Bundled with Nimbus — no separate install required. Uses native JMAP over HTTPS
(no extra runtime dependencies beyond the MCP SDK).

## Quickstart

Authentication is a single Fastmail API token (create one under Fastmail
Settings → Privacy & Security → API tokens, with mail read/write scope).
Configure the connector, then query or send. `nimbus connector auth fastmail` does not work for this connector — set the Vault keys directly.

```bash
nimbus vault set fastmail.api_token <your-fastmail-api-token>
# Optional — only for a JMAP-compatible host other than api.fastmail.com:
# nimbus vault set fastmail.base_url https://api.example.com
nimbus ask "Summarize my unread Fastmail from this week"
```

JMAP is contacted over HTTPS at `api.fastmail.com` (the session and API
endpoints), which is the only host on the connector's sandbox network
allow-list. An optional base-URL override supports JMAP-compatible hosts.

## Standalone

Outside the gateway there is no Vault: set these in the environment your MCP client starts the connector with.

| Variable | Required | What it holds |
| --- | --- | --- |
| `FASTMAIL_API_TOKEN` | yes | A Fastmail API token. |
| `FASTMAIL_BASE_URL` | no | The JMAP server's address. Default `https://api.fastmail.com`. |

## Tools

- `fastmail_list` — list recent emails (headers + attachment metadata + preview).
- `fastmail_get` — fetch one email by JMAP id (headers + attachment metadata + preview).
- `fastmail_search` — full-text search (JMAP `Email/query` text filter).
- `fastmail_mail_send` — send a new email via JMAP EmailSubmission. Requires
  Gateway HITL `email.send`.

### The writes

One tool writes, `fastmail_mail_send`, registered through the consent registrar. Outside the gateway
it is gated by owner consent, a write-scope allow-list, a mutation budget and an audit record; in
the gateway the executor is the gate.

| Tool | Changes | Recoverable | Scope target |
| --- | --- | --- | --- |
| `fastmail_mail_send` | Sends a new email with JMAP EmailSubmission. | `false`; `capturePreState` records `{to, subject}`, since a sent mail cannot be recalled. | `recipient:<address>` |

Scope it with `NIMBUS_MCP_FASTMAIL_WRITE_SCOPE`, a comma-separated list of `kind:value` terms matched
exactly. The only kind is `recipient`; an unknown kind fails at startup, and an unset or empty scope
refuses every write. Scope: one `recipient:<address>` term per address; every address in `to`, `cc`
and `bcc` must be in scope (a display name is dropped; the address inside `<>` is what is checked;
an entry that is not exactly one simple address is checked as written).

## See also

- [Email Connector Documentation](https://nimbus-agent.dev/user-guide/connectors/)
- [Nimbus Architecture Overview](https://nimbus-agent.dev/architecture-overview/)
- [HITL and Safety](https://nimbus-agent.dev/user-guide/hitl-and-safety/)

## License

AGPL-3.0
