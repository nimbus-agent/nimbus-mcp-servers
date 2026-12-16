# Bigeye Connector

## What this is

First-party Nimbus MCP connector for [Bigeye](https://www.bigeye.com/).
Indexes the user's **Bigeye data-quality issues** as `data_quality_test` items in the
local index and exposes three read-only tools to the Nimbus agent
(`bigeye_list`, `bigeye_get`, `bigeye_search`) plus two HITL-gated
issue-lifecycle write tools (`bigeye_issue_acknowledge`, `bigeye_issue_resolve`). Indexes issue metadata and
monitored table names for cross-connector lineage — **NEVER row data or cell values**.

Uses an API key, sent as `Authorization: apikey <key>`
([Using API Keys](https://docs.bigeye.com/docs/using-api-keys.md)), against a
per-tenant Bigeye instance (`base_url`).
The per-tenant host is derived from `bigeye.base_url` at spawn time (like
the Looker/Tableau/Snowflake connectors).

## Install

Bundled with Nimbus — no separate install required.

## Quickstart

```bash
nimbus vault set bigeye.base_url https://app.bigeye.com
nimbus vault set bigeye.api_key <your-bigeye-api-key>

nimbus ask "Which tables have active Bigeye data-quality breaches?"
```

The gateway injects `BIGEYE_BASE_URL` and `BIGEYE_API_KEY` at spawn time via
`phase3AddBigeyeMcp`; the connector itself never touches the vault.

The connector lists issues with `POST /api/v1/issues/fetch`
([Get issues](https://docs.bigeye.com/reference/issueservice_getissues-1.md)),
paging on `paginationInfo.nextCursor`, and reads one with
`GET /api/v1/issues/{issueId}`
([Get issue](https://docs.bigeye.com/reference/issueservice_getissue-1.md)).
Each documented `Issue` is emitted in the shape the gateway reads:

| Emitted field | From the documented `Issue` field |
| --- | --- |
| `issueId` | `id` (int32), as a string |
| `name` / `summary` / `description` | the same fields |
| `status` | `currentStatus` |
| `priority` | `priority` |
| `openedTimeSeconds` | `openedTimeSeconds` |
| `monitoredTable` | `metricMetadata.schemaName` + `.` + `metricMetadata.datasetName`, else `null` |
| `slaStatus`, `anomaly` | always `null` — `Issue` has no such field |

The gateway-side syncable
(`packages/gateway/src/connectors/bigeye-sync.ts`) drains `bigeye_list`, then
upserts each issue as a `data_quality_test` item with metadata
`{ monitoredDataModelKeys, slaStatus, anomaly }`.

Vault keys:

| Key | Required | Purpose |
| --- | --- | --- |
| `bigeye.base_url` | yes | Per-tenant Bigeye instance URL (e.g. `https://app.bigeye.com`). |
| `bigeye.api_key` | yes | Bigeye API key (sent as `apikey <key>`). |

Tools exposed:

| Tool | Purpose |
| --- | --- |
| `bigeye_list` | List Bigeye data-quality issues; optional `cursor` and `limit` (default 200, max 500); returns `{ items, nextCursor }`. |
| `bigeye_get` | Fetch one issue by its numeric id. |
| `bigeye_search` | Substring search across the first 500 issues by name, summary and description. |
| `bigeye_issue_acknowledge` | Acknowledge a Bigeye issue. HITL-gated. |
| `bigeye_issue_resolve` | Resolve (close) a Bigeye issue. HITL-gated. |

The three list/get/search tools are read-only; the two write tools require
Gateway HITL approval (`hitlRequired` is `["write"]`).

### The writes

Both write tools go through the consent registrar and are declared `recoverable: true`, so neither
has a `capturePreState`: an issue's status can be set again. Outside the gateway each is gated by
owner consent, a write-scope allow-list, a mutation budget and an audit record; in the gateway the
executor is the gate.

| Tool | Changes | Recoverable | Scope target |
| --- | --- | --- | --- |
| `bigeye_issue_acknowledge` | Sets one issue's status to `ISSUE_STATUS_ACKNOWLEDGED` (`PUT /api/v1/issues/{issueId}`, `{ statusUpdate: { newStatus } }`). | `true` | `issue:<issueId>` |
| `bigeye_issue_resolve` | Sets one issue's status to `ISSUE_STATUS_CLOSED` (the same request). | `true` | `issue:<issueId>` |

Scope them with `NIMBUS_MCP_BIGEYE_WRITE_SCOPE`, a comma-separated list of `kind:value` terms matched
exactly. The only kind is `issue`, matched against the `issueId` argument; an unknown kind fails at
startup, and an unset or empty scope refuses every write.

## See also

- [Nimbus Connectors Overview](https://nimbus-agent.dev/user-guide/connectors/)
- [Nimbus Architecture Overview](https://nimbus-agent.dev/architecture-overview/)
- [HITL and Safety](https://nimbus-agent.dev/user-guide/hitl-and-safety/)

## License

AGPL-3.0
