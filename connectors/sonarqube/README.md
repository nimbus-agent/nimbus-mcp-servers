# SonarQube / SonarCloud Connector

## What this is

First-party Nimbus MCP connector for SonarQube and SonarCloud. Indexes
the user's open SonarQube **issues** (BUG / VULNERABILITY / CODE_SMELL)
as `sonarqube:code_issue` items in the local index and exposes three
read tools (`sonarqube_list`, `sonarqube_get`, `sonarqube_search`), a hotspot read, and two
approval-gated write tools (issue transition, hotspot review).

## Install

Bundled with Nimbus — no separate install required.

## Quickstart

```bash
# SonarCloud (SaaS)
nimbus vault set sonarqube.token <your-sonarcloud-token>
nimbus vault set sonarqube.organization <your-org-key>
nimbus ask "What critical SonarQube findings landed this week?"

# Self-hosted SonarQube
nimbus vault set sonarqube.token <your-sonarqube-token>
nimbus vault set sonarqube.url https://sonarqube.example.com
```

The Gateway injects `sonarqube.token` as `SONARQUBE_TOKEN` env at spawn
time; the connector itself never touches the vault. Standalone, set `SONARQUBE_TOKEN` yourself.
Two more variables are optional: `SONARQUBE_URL` for a self-hosted server (default
`https://sonarcloud.io`), and `SONARQUBE_ORGANIZATION`, which limits the project list to one
organization. The gateway-side
syncable (`packages/gateway/src/connectors/sonarqube-sync.ts`) walks
`/api/components/search?qualifiers=TRK` → `/api/issues/search` and
upserts each open issue with metadata
`{ severity, type, status, rule, component, project_key, file_path,
line, tags, effort, debt, message, creation_date, update_date,
canonical_url }`.

`sonarqube.url` defaults to `https://sonarcloud.io`. Self-hosted
SonarQube users supply their own URL via that vault key — see
[`docs/sandbox.md`](https://github.com/nimbus-agent/Nimbus/blob/main/docs/sandbox.md) for the Task 14
runtime-merge follow-up that will allow the sandbox's network allow-list
to extend beyond `sonarcloud.io` at runtime; until then, self-hosted
syncs run with the broader manifest network permission.

Tools exposed:

| Tool                         | Purpose                                                                |
| ---------------------------- | ---------------------------------------------------------------------- |
| `sonarqube_list`             | List projects, or open issues for a project (type + severity filters). |
| `sonarqube_get`              | Fetch a single issue by key.                                           |
| `sonarqube_search`           | Substring search across issue messages, rule ids, components, tags.    |
| `sonarqube_hotspot_get`      | Fetch one security hotspot by key (a fixed set of fields).             |
| `sonarqube_issue_transition` | Accept, mark false-positive, or reopen an issue (write; needs approval). |
| `sonarqube_hotspot_review`   | Review a security hotspot (write; needs approval).                     |

The three list/get/search tools are read-only and keep their transport. The three new
tools send every request through a guarded client: https only (or http to a loopback host),
and a redirect is refused, never followed. A self-hosted server reached over plain http on a
host that is not loopback is therefore refused for the new tools (the older reads still work).

### `sonarqube_issue_transition` (write)

`POST api/issues/do_transition` with `transition` (`accept`, `falsepositive` or `reopen`)
and an optional `comment` (1 to 1000 characters). Works on SonarQube Cloud and SonarQube Server.
It returns `{ ok, issue: { key, issueStatus, status, resolution, rule, project } }`;
the issue's author and assignee are never returned.

- **Token:** the "Administer Issues" permission, and a **user token**: SonarQube Cloud's scoped
  organization tokens are not accepted. A 403 says so.
- **Reversing:** `reopen` undoes `accept` and `falsepositive` through the same tool, but it
  leaves the issue `OPEN`, which may differ from the state before (`CONFIRMED`, for example).
  The exact prior `issueStatus`, `status` and `resolution` are recorded in the audit pre-state.

### `sonarqube_hotspot_review` (write) and `sonarqube_hotspot_get`

`POST api/hotspots/change_status` with `status` (`TO_REVIEW` or `REVIEWED`), a `resolution`
(`FIXED`, `SAFE` or `ACKNOWLEDGED`; required with `REVIEWED`, refused with `TO_REVIEW`) and an
optional `comment`. `ACKNOWLEDGED` exists on SonarQube Server 10.1 and later, and is refused
when the base host is a SonarQube Cloud instance: `sonarcloud.io` (EU), `sonarqube.us` (US) or
`sonarqube.au` (AU). The tool reads the hotspot back and returns it, or
`{ ok: true, readBack: "failed" }` if that read fails.

SonarQube Cloud deprecated `api/hotspots/*` on 16 June 2026. The calls still work, and are kept for
SonarQube Server and for SonarQube Cloud until the API is removed.

- **Token:** the "Administer Security Hotspots" permission, and a **user token** (not a
  SonarQube Cloud scoped organization token).
- **Reversing:** `TO_REVIEW` undoes a review and restores the exact prior state: the prior
  `status` and `resolution` are recorded in the audit pre-state.
- **Standalone:** set `NIMBUS_MCP_SONARQUBE_WRITE_SCOPE` to `issue:<key>` and `hotspot:<key>`
  terms; the call asks a human first. In the gateway the executor's approval gate applies instead.

## See also

- [Nimbus Connectors Overview](https://nimbus-agent.dev/user-guide/connectors/)
- [Nimbus Architecture Overview](https://nimbus-agent.dev/architecture-overview/)
- [HITL and Safety](https://nimbus-agent.dev/user-guide/hitl-and-safety/)

## License

AGPL-3.0
