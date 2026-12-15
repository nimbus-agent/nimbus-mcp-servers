# GitGuardian Connector

## What this is

First-party Nimbus MCP connector for GitGuardian secret-incident monitoring. It exposes four
**read** tools over a workspace's secret incidents and where they were found, and one **write** tool,
`gitguardian_incident_set_status`, which changes an incident's status after the owner approves it
(`hitlRequired` is `["write"]`).

## Install

Today this is a standalone MCP connector. It is not yet known to the Nimbus gateway: run it through
the `nimbus-connector` launcher, or point any MCP client at it, with `GITGUARDIAN_API_KEY` set.

## Quickstart

```bash
GITGUARDIAN_API_KEY=<your-gitguardian-api-key> npx @nimbus-dev/connectors gitguardian
```

Nimbus indexing of GitGuardian incidents arrives in a later Nimbus release. There the key will be the
Vault item `gitguardian.api_key`, which the gateway will inject as `GITGUARDIAN_API_KEY` at spawn
time; this connector itself never touches the vault.

## Configuration

| Variable | Required | Meaning |
| --- | --- | --- |
| `GITGUARDIAN_API_KEY` | yes | A GitGuardian API key, sent as `Authorization: Token <key>`. Scope `incidents:read` for the read tools; `incidents:write` as well for `gitguardian_incident_set_status`. A read-only key keeps working for reads. |
| `GITGUARDIAN_API_URL` | no | The API base. Default `https://api.gitguardian.com/v1`; EU `https://api.eu1.gitguardian.com/v1`; self-hosted `https://<host>/exposed/v1`. |

`GITGUARDIAN_API_URL` must be HTTPS (plain HTTP only to a loopback host), must not carry credentials,
and must not contain a `?` or `#`. A value that breaks one of these is refused before any request,
with a message that names the variable and never its value. A redirect to another origin is not
followed, and the key is never sent to it.

## Tools

| Tool | Purpose |
| --- | --- |
| `gitguardian_list` | List incidents. Filters `status`, `severity`, `validity` (each ONE value, as the API takes them), `date_after`, `date_before`, `ordering`; `per_page` 1-100 (default 50), `cursor`. Returns `{ incidents, next_cursor }`. |
| `gitguardian_get` | One incident by integer id, without its occurrences. |
| `gitguardian_occurrence_list` | The occurrences of one incident (`incident_id` required): source, commit, file path. `per_page`, `cursor`. Returns `{ occurrences, next_cursor }`. |
| `gitguardian_search` | Substring match over the open incidents (status `TRIGGERED` and `ASSIGNED`, one page of up to 100 each, merged by id) on `incident_name` and the detector's display name. |
| `gitguardian_incident_set_status` | **Write.** Resolve, ignore or reopen one incident (`id`), then optionally post a note. See below. |

`next_cursor` is a cursor value read from the response's `Link: rel="next"` header, never a URL. It
is `null` when there is no next page, or when the link names another host or port. Pass it back as
`cursor`; it is sent only as an encoded query value on the tool's fixed path.

## Changing an incident's status

`gitguardian_incident_set_status` takes `id`, `status` and, by status, one more field. It needs an API
key with the `incidents:write` scope (a 403 says so); the read tools keep working with a read-only key.

| `status` | Needs | Endpoint |
| --- | --- | --- |
| `RESOLVED` | `secret_revoked` (true or false) | `POST /incidents/secrets/{id}/resolve` |
| `IGNORED` | `ignore_reason`: `test_credential`, `false_positive`, `low_risk` or `invalid` | `POST …/ignore` |
| `TRIGGERED` or `ASSIGNED` | nothing (both mean reopen) | `POST …/reopen`, no body |

`secret_revoked` with any other status, and `ignore_reason` with any other status, are refused, and so
is `RESOLVED` without `secret_revoked` and `IGNORED` without `ignore_reason`: before the consent
prompt when run standalone, and again before any request when run by the gateway. An optional `note`
(1 to 10000 characters) is posted to `…/notes` after the status change. The result is
`{ ok, incident, note }`: `incident` is the shaped incident as GitGuardian returned it, and `note` is
`"none"`, `"added"`, `"failed: <status>"` (an HTTP error) or `"failed: request"` (a network error, a
refused redirect or a malformed answer). A failed note never hides the status change, which has
already happened.

**Reversing.** Reopening undoes a resolve or an ignore, and resolving or ignoring an open incident is
undone by reopening it. A reopened incident lands in `TRIGGERED` or `ASSIGNED` as GitGuardian decides
(read `incident.status`), which may not be the state before. The exact prior `status`,
`secret_revoked`, `ignore_reason` and `assignee_id` are recorded in the audit pre-state before the
change. A 409 means the incident is not in a state that allows the change.

**Standalone.** Set `NIMBUS_MCP_GITGUARDIAN_WRITE_SCOPE` to `incident:<id>` terms; the call asks a human first. In the gateway the executor's approval gate applies instead.

## What never leaves the server

Every result is built from a named allow-list of fields; nothing in the response is passed through,
so a field GitGuardian adds later is dropped until it is listed here.

- Incident: `id`, `date`, `status`, `severity`, `validity`, `secret_revoked`, `occurrences_count`,
  `regression`, `incident_name`, `risk_score`, `triggered_at`, `resolved_at`, `ignored_at`,
  `ignore_reason`, `assignee_email`, `gitguardian_url` (the dashboard link, which needs a login),
  `tags`, and `detector` reduced to `name`, `display_name`, `nature`, `family`.
- Occurrence: `id`, `incident_id`, `kind`, `sha`, `date`, `filepath`, `presence`, `change_type`,
  `url`, `author_name`, and `source` reduced to `id`, `type`, `full_name`, `url`.

Secret-derived fields are dropped by construction: `secret_hash`, `hmsl_hash`, `secret_id`, the
`matches` that locate a secret, and `share_url`, a public link that shows it. So are `feedback_list`,
`secret_presence`, `author_info`, `custom_tags`, `destination_tickets`, and the occurrences embedded
in an incident (use `gitguardian_occurrence_list`). The occurrence-content endpoint is not exposed.
Strings are length-capped and a field of an unexpected type becomes `null`.

An error carries the HTTP status only (`GitGuardian 401`, plus `rate limited` on 429), never the response
body. A 403 on a write or on its pre-state read says the key needs the `incidents:write` scope (the
pre-state read also names `incidents:read`), and a 409 on the status change says the incident is not in a
state that allows it. A successful response of the wrong shape is `GitGuardian: malformed response`;
on the status change it adds `(the change may have been applied)`.

## Known bound

Self-hosted GitGuardian hosts work when you run the connector yourself with `GITGUARDIAN_API_URL`
set, but the static sandbox manifest lists only `api.gitguardian.com` and `api.eu1.gitguardian.com`.
Merging a self-hosted host into the sandbox's network allow-list at runtime is a follow-up, as for
Semgrep.

## See also

- [Nimbus Connectors Overview](https://nimbus-agent.dev/user-guide/connectors/)
- [Nimbus Architecture Overview](https://nimbus-agent.dev/architecture-overview/)
- [HITL and Safety](https://nimbus-agent.dev/user-guide/hitl-and-safety/)

## License

AGPL-3.0
