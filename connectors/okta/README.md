# Okta Connector

## What this is

First-party Nimbus MCP connector for [Okta](https://www.okta.com). It does one thing in a security
incident: suspend one user, or lift that suspension, each after the owner approves it. The one read
(`okta_user_get`) exists to show who a write is about to change.

No tool reads the System Log. The gateway indexes security events itself; that code lives in the
Nimbus monorepo, not here.

## Install

Bundled with Nimbus — no separate install required.

## Quickstart

```bash
nimbus vault set okta.org_url https://example.okta.com
nimbus vault set okta.token <your-okta-api-token>
```

The gateway injects `okta.org_url` as `OKTA_ORG_URL` and `okta.token` as `OKTA_API_TOKEN` at spawn
time; the connector itself never touches the vault. Both are read on every call.

| Variable | Required | Purpose |
| --- | --- | --- |
| `OKTA_ORG_URL` | yes | The org's address alone, e.g. `https://example.okta.com` or a custom domain such as `https://login.example.com`. It must be **https** on the default port, with no path, query, fragment or credentials, and may not be an IP address or a local host. There is no default. The token is sent to this host, so set only your own org's address. |
| `OKTA_API_TOKEN` | yes | An Okta API token, sent as `Authorization: SSWS <token>`. It has the rights of the admin who created it, stops working when that admin is deactivated, and expires after 30 days without use. |
| `NIMBUS_MCP_OKTA_WRITE_SCOPE` | standalone writes only | The write allow-list; see [The writes](#the-writes). Unset means no write is authorised. |

A token made by a Read-only Administrator can read users. Suspending needs an admin role that manages
users; which is the least such role has not been confirmed. OAuth service apps are not supported.

Requests time out after 15 seconds. A read never follows a redirect to another origin, and a write
follows none.

Tools exposed:

| Tool | Purpose |
| --- | --- |
| `okta_user_get` | One user by id: `id`, `login`, `status` and `lastLogin` (the last sign-in to Okta, not to an app). No other profile field is returned. |
| `okta_user_suspend` (write) | Suspend one `ACTIVE` user. |
| `okta_user_unsuspend` (write) | Lift the suspension of one `SUSPENDED` user. |

`userId` is Okta's own id (`00u` and 17 more characters). Okta's API also takes a login, a short name
or `me` there; this connector refuses them, so a call names exactly one account. The two writes also
take that account's `login`, exactly as `okta_user_get` gives it. An id nobody can read by eye is not
enough to approve a suspension on, so a login that is not the account's is refused before the write.

### The writes

Both declare `hitlRequired: ["write"]` and need owner approval. Each reads the user first and is
refused, with nothing sent, unless the status is the one it starts from. Afterwards it reads the user
back: `confirmed` is `true` only when that read shows the same login and the new status, and a failed read-back is
reported as `confirmError`, not as a failed write.

- A 4xx answer means Okta refused the change, and the error says it was not applied. After any other
  failure (a timeout, a 5xx, a redirect) the error says it may have been applied.
- **What a suspension ends.** Okta documents that a suspended user's active Okta sessions are stopped
  and that they cannot start a new one; group and app assignments are kept. Whether OAuth tokens
  already issued, or sessions already open in other apps, also end is not confirmed: end those in the
  apps themselves.
- Neither write is declared recoverable. Unsuspending does not restore ended sessions, and a sign-in
  made after an unsuspend cannot be undone. The user's state is read just before the write.
  Outside the gateway it is kept only when `NIMBUS_MCP_AUDIT_LOG` is set, in the entry appended once
  the write has run or failed. If that read fails, the entry says so and the write still runs.

Outside the gateway, scope them with `NIMBUS_MCP_OKTA_WRITE_SCOPE=user:<userId>`, one exact user id
per term.

Not run against a live Okta org: the requests and replies follow Okta's published API specification.

## See also

- [Nimbus Connectors Overview](https://nimbus-agent.dev/user-guide/connectors/)
- [Nimbus Architecture Overview](https://nimbus-agent.dev/architecture-overview/)
- [HITL and Safety](https://nimbus-agent.dev/user-guide/hitl-and-safety/)

## License

AGPL-3.0
