# FireHydrant Connector

## What this is

First-party Nimbus MCP connector for [FireHydrant](https://firehydrant.com). It lists and reads
incidents, and offers two owner-approved write tools that resolve or close one.

The people FireHydrant names on an incident (its creator, roles, note authors) are left out of every
reply, with their email addresses. The incident's own text is returned as it was written.

## Install

Bundled with Nimbus — no separate install required.

## Quickstart

```bash
nimbus vault set firehydrant.token <your-firehydrant-api-key>

nimbus ask "Which FireHydrant incidents are open?"
```

The gateway injects `firehydrant.token` as `FIREHYDRANT_API_KEY` at spawn time; the connector itself
never touches the vault. It is read on every call.

| Variable | Required | Purpose |
| --- | --- | --- |
| `FIREHYDRANT_API_KEY` | yes | A FireHydrant API key (`fhb-...`), sent as `Authorization: Bearer <key>`. Account owners manage these keys. |
| `NIMBUS_MCP_FIREHYDRANT_WRITE_SCOPE` | standalone writes only | The write allow-list; see [The writes](#the-writes). Unset means no write is authorised. |

Requests go to `https://api.firehydrant.io/v1`, which is not configurable, and time out after 15
seconds. A read never follows a redirect to another origin, and a write follows none. FireHydrant
allows 50 requests in 10 seconds for the whole account.

Tools exposed:

| Tool | Purpose |
| --- | --- |
| `firehydrant_incidents_list` | One page of incidents (`perPage` up to 200, default 50), optionally by update time or a text `query`, with FireHydrant's page counts. |
| `firehydrant_incident_get` | One incident by id, in the same form. |
| `firehydrant_incident_resolve` (write) | Resolve one incident. |
| `firehydrant_incident_close` (write) | Close one incident; normally it is resolved first. |

An incident is shown with its number, name, severity, priority, milestones, services, environments,
tags, tickets and text. Each text is cut at 16,384 characters and each list at 50 entries, and the
reply says when that happened.

### The writes

Both declare `hitlRequired: ["write"]` and need owner approval. Neither is recoverable: no tool here
reopens an incident. The incident is read just before the write. Outside the gateway it is kept only
when `NIMBUS_MCP_AUDIT_LOG` is set, in the entry appended once the write has run or failed.

- Each reads the incident first. A resolve is refused when a milestone of the post-incident or closed
  phase already has a time, and a close when one of the closed phase has. An organisation can rename
  its milestones, so the phases of the incident's own lifecycle are used, not milestone names. When
  the lifecycle has no such phase the write is refused, since nothing can be told.
- Status page subscribers are **not** emailed; FireHydrant's own default would email them.
- FireHydrant's documentation says a close can also close child incidents, without saying when.
- A 4xx answer means FireHydrant refused the change, and the error says it was not applied. After any
  other failure the error says it may have been applied.
- Afterwards the incident is read back: `confirmed` is `true` only when that read shows a time in the
  phase the write ends in.

Outside the gateway, scope them with `NIMBUS_MCP_FIREHYDRANT_WRITE_SCOPE=incident:<incidentId>`, one
exact id per term.

Not run against a live FireHydrant account: the requests and replies follow FireHydrant's published
API specification. It marks four list fields of both writes as required, which its own SDK example
leaves out; they are left out here too.

## See also

- [Nimbus Connectors Overview](https://nimbus-agent.dev/user-guide/connectors/)
- [Nimbus Architecture Overview](https://nimbus-agent.dev/architecture-overview/)
- [HITL and Safety](https://nimbus-agent.dev/user-guide/hitl-and-safety/)

## License

AGPL-3.0
