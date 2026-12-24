# iCloud Mail + Calendar Connector

## What this is

Nimbus MCP connector for **iCloud Mail** (IMAP/SMTP) and **iCloud Calendar**
(CalDAV). It indexes your iCloud Mail as `apple:email` items and your iCloud
Calendar events as `apple:event` items, and can send mail, save drafts, and
create or delete calendar events — all behind a Human-in-the-Loop (HITL)
consent gate.

### iCloud Mail — what is indexed

By design this connector indexes **headers + a short plain-text body preview +
attachment metadata only**:

- **Headers** — subject, from, to/cc, date, message-id (from the IMAP `ENVELOPE`).
- **Body preview** — a single capped (~2 KB / 2000 chars) plain-text excerpt.
- **Attachment metadata** — filename, size, and mimetype (from `BODYSTRUCTURE`).

It **never** downloads or parses attachment bytes and never fetches the full
message body. There is no surface to request `BODY[]` or an attachment part.

### iCloud Calendar — what is indexed

Calendar events are indexed as:

- **Summary, start/end, location, organizer, status** — from the CalDAV
  `VEVENT` (expanded server-side for recurring events; no client-side RRULE
  engine).
- **Attendee emails** — all `ATTENDEE` lines from each event.
- **Notes preview** — a capped (~2 KB / 2000 chars) excerpt of the event
  `DESCRIPTION`. Full descriptions are never returned.
- **Recurrence** — expanded server-side via CalDAV `<C:expand>`; overridden
  occurrences key on `<UID>:<RECURRENCE-ID>`.

### Forced sender

`apple_mail_send` and `apple_mail_draft_create` always set `From` to the
authenticated iCloud email address. Callers cannot supply a different `From`.

## Install

Bundled with Nimbus — no separate install required.

### Prerequisites — app-specific password

iCloud Mail and CalDAV require an **app-specific password** (your main Apple ID
password is not accepted). To generate one:

1. Sign in at [appleid.apple.com](https://appleid.apple.com).
2. Go to **Sign-In & Security** → **App-Specific Passwords**.
3. Click **+** (Generate an App-Specific Password).
4. Label it (e.g. "Nimbus") and copy the generated password.

Store your iCloud email and the app-specific password in the Nimbus Vault.
`nimbus connector auth apple` does not work for this connector — set the Vault keys directly.

```bash
nimbus vault set apple.icloud_email you@icloud.com
nimbus vault set apple.icloud_app_password <app-specific-password>
```

The single app-specific password authenticates all three protocols: IMAP, SMTP,
and CalDAV.

### Fixed iCloud endpoints

The connector uses Apple's published fixed endpoints — no per-tenant
host/port configuration:

| Protocol | Host | Port | TLS |
|----------|------|------|-----|
| IMAP (read + drafts) | `imap.mail.me.com` | 993 | TLS |
| SMTP (send) | `smtp.mail.me.com` | 587 | STARTTLS |
| CalDAV (calendar) | `caldav.icloud.com` | 443 | HTTPS (bootstrap); resolved to `p##-caldav.icloud.com` after principal discovery |

## Quickstart

```bash
nimbus vault set apple.icloud_email you@icloud.com
nimbus vault set apple.icloud_app_password <app-specific-password>
nimbus ask "Summarize my unread iCloud mail from this week"
nimbus ask "What meetings do I have next week in my iCloud Calendar?"
```

## Standalone

Outside the gateway there is no Vault: set these in the environment your MCP client starts the connector with.

| Variable | Required | What it holds |
| --- | --- | --- |
| `APPLE_ICLOUD_EMAIL` | yes | The Apple ID's email address. |
| `APPLE_ICLOUD_APP_PASSWORD` | yes | An app-specific password for that Apple ID, not the account password. |

The connector does not start when either is unset.

## Tools

### Mail read tools (no HITL)

- `apple_list` — list recent iCloud Mail messages (headers + attachment
  metadata + ≤2000-char preview). Never returns full bodies or attachment bytes.
- `apple_get` — fetch one message by uid (headers + attachment metadata +
  ≤2000-char preview).
- `apple_search` — substring search over message headers (subject/from/to).

### Mail write tools (HITL-gated)

- `apple_mail_send` — send a new email via iCloud SMTP. Requires Gateway HITL
  `email.send`. `From` is always pinned to the authenticated iCloud email.
- `apple_mail_draft_create` — save a draft to the iCloud Mail Drafts folder
  via IMAP APPEND. Requires Gateway HITL `email.draft.create`. `From` is always
  pinned to the authenticated iCloud email.

### Calendar read tools (no HITL)

- `apple_calendar_list` — list events across iCloud Calendar within a UTC time
  window. Returns summary, start/end, location, organizer, attendee emails, and
  a ≤2000-char notes preview. Never returns full event descriptions beyond the
  capped preview.
- `apple_calendar_event_get` — get one event by its object href, with its ETag (see Behaviour notes).

### Calendar write tools (HITL-gated)

- `apple_calendar_event_create` — create a new event in iCloud Calendar via
  CalDAV PUT. Requires Gateway HITL `calendar.event.create`. `start` and `end`
  must be UTC in the form `YYYYMMDDTHHMMSSZ`: all-day and floating-time events
  are refused. `summary`, `description`, `location` and `calendar` are refused
  when they contain a line break or any other control character (so a
  multi-line description is refused, not rewritten); each attendee must be one
  email address with no whitespace or control character; a given `uid` must be
  1-200 characters of `A-Z a-z 0-9 . _ @ -`.
- `apple_calendar_event_delete` — delete an event from iCloud Calendar via
  CalDAV DELETE by href. Requires Gateway HITL `calendar.event.delete`.

### The writes

Four tools write, and every one is registered through the one consent registrar, so mail and
calendar share one write budget. Outside the gateway each is gated by owner consent, a write-scope
allow-list, a mutation budget and an audit record; in the gateway the executor is the gate. Scope
them with `NIMBUS_MCP_APPLE_WRITE_SCOPE`, a comma-separated list of `kind:value` terms matched
exactly. Two kinds exist, `recipient` and `calendar`; an unknown kind fails at startup, and an unset
or empty scope refuses every write.

| Tool | Changes | Recoverable | Scope target |
| --- | --- | --- | --- |
| `apple_mail_send` | Sends a new email over iCloud SMTP. | `false`; `capturePreState` records `{to, subject}`, since a sent mail cannot be recalled. | `recipient:<address>` |
| `apple_mail_draft_create` | Appends a draft to the iCloud Drafts folder over IMAP. | `true`; a draft can be edited or deleted afterwards. | `recipient:<address>` |
| `apple_calendar_event_create` | Creates an event with a CalDAV PUT. | `true` | `calendar:<name>`; the target is the `calendar` argument, or `default` when it is omitted. |
| `apple_calendar_event_delete` | Deletes an event with a CalDAV DELETE. | `false`; `capturePreState` records `{href}`, which is all that identifies the event afterwards (`apple_calendar_event_get` reads it first). | `calendar:<name>`; the target is the display name of the calendar the event is in, resolved from the `href` against the calendars the last discovery found (as `apple_calendar_list` or startup does), with no request. An `href` under none of them is refused before any prompt. |

Mail scope: one `recipient:<address>` term per address; every address in `to`, `cc` and `bcc` must
be in scope (a display name is dropped; the address inside `<>` is what is checked; an entry that is
not exactly one simple address is checked as written).

A create and a delete are scoped the same way, by calendar name, so one `calendar:<name>` term
allows both. Behaviour change: a delete used to be scoped by the event `href`; an existing
`calendar:<href>` term no longer matches and must be replaced with the calendar's name.

### Privacy contract

All tools enforce a **metadata-only / ≤2000-char preview** contract:
mail bodies, attachment bytes, and full calendar descriptions are never
returned, stored, or transmitted beyond the capped preview.

## Behaviour notes

- `apple_calendar_event_get {href}` returns one event in the shape `apple_calendar_list` uses, plus the
  object's `etag` (RFC 4791 5.3.4: a GET on a calendar object MUST return an ETag), the before-state of
  `apple_calendar_event_delete`.
- `apple_calendar_event_get` and `apple_calendar_event_delete` refuse an `href` that is not under one of
  the account's own discovered calendars (compared as normalised URLs, so `..`, a sibling prefix, another
  host, another port or embedded credentials all fail) BEFORE any request. Until now the delete took any
  `href` and sent the iCloud credential to whatever host it named. The delete is still unconditional
  (no `If-Match`).

## See also

- [Connector Documentation](https://nimbus-agent.dev/user-guide/connectors/)
- [Nimbus Architecture Overview](https://nimbus-agent.dev/architecture-overview/)
- [HITL and Safety](https://nimbus-agent.dev/user-guide/hitl-and-safety/)
- [Apple app-specific passwords](https://support.apple.com/en-us/102654)

## License

AGPL-3.0
