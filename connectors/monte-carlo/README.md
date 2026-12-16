# Monte Carlo Connector

## What this is

First-party Nimbus MCP connector for [Monte Carlo](https://www.montecarlodata.com/).
Indexes the user's **Monte Carlo data-quality incidents** as
`montecarlo:data_quality_test` items in the local index and exposes three
read-only tools to the Nimbus agent (`montecarlo_list`, `montecarlo_get`,
`montecarlo_search`) plus two HITL-gated write tools
(`montecarlo_incident_acknowledge`, `montecarlo_incident_resolve`). Each incident's monitored table is normalized into a
`monitoredDataModelKeys` metadata field so the graph populator automatically
emits `data_quality_test --monitors--> data_model` lineage edges to the
corresponding warehouse tables.

Uses the Monte Carlo GraphQL API at `api.getmontecarlo.com` with API key pair
auth (`x-mcd-id` / `x-mcd-token` headers).

## Install

Bundled with Nimbus — no separate install required.

## Quickstart

```bash
nimbus vault set montecarlo.api_id   <your-api-id>
nimbus vault set montecarlo.api_token <your-api-token>

nimbus ask "Are there any open Monte Carlo incidents on the revenue table?"
```

The API key pair is available from the Monte Carlo UI under **Settings → API**.
The gateway injects `MONTECARLO_API_ID` and `MONTECARLO_API_TOKEN` at spawn
time; the connector itself never touches the vault.

The connector reads alerts with the GraphQL query `getAlerts`, the documented
replacement for the deprecated `getIncidents`
([API reference](https://apidocs.getmontecarlo.com/#query-getAlerts)). That
query needs a time range within two months, so `montecarlo_list` and
`montecarlo_search` cover alerts **updated in the last 59 days**. Each alert is
emitted in the incident shape the gateway reads:

| Emitted field | From the documented `Alert` field |
| --- | --- |
| `incidentId` | `id` (UUID, the id in `https://getmontecarlo.com/alerts/<id>`) |
| `title` | `title` |
| `status` | `status` (`AlertStatus`) |
| `severity` | `severity` |
| `firstSeenAt` | `createdTime` |
| `monitoredTable` | `tables[0].tableId` (first that names one), else `null` |
| `url` | `url` |

The gateway-side syncable
(`packages/gateway/src/connectors/monte-carlo-sync.ts`) drains
`montecarlo_list`, then upserts each incident as a `data_quality_test` item
with metadata `{ monitoredDataModelKeys, status, severity, firstSeenAt }`.

Vault keys:

| Key | Required | Purpose |
| --- | --- | --- |
| `montecarlo.api_id` | yes | Monte Carlo API key ID. |
| `montecarlo.api_token` | yes | Monte Carlo API token. |

Tools exposed:

| Tool | Purpose |
| --- | --- |
| `montecarlo_list` | List incidents updated in the last 59 days; optional `cursor` and `limit` (default 200, max 500); returns `{ items, nextCursor }`. |
| `montecarlo_get` | Fetch one incident by its alert UUID (`getAlerts(ids: …)`). |
| `montecarlo_search` | Substring search across the first 500 incidents updated in the last 59 days (id, status, severity, table). |
| `montecarlo_incident_acknowledge` | Acknowledge a Monte Carlo incident. HITL-gated. |
| `montecarlo_incident_resolve` | Resolve a Monte Carlo incident. HITL-gated. |

The three list/get/search tools are read-only; the two write tools require
Gateway HITL approval (`hitlRequired` is `["write"]`).

### The writes

Both go through the consent registrar. Outside the gateway each is gated by owner consent, a
write-scope allow-list, a mutation budget and an audit record; in the gateway the executor is the
gate. Scope them with `NIMBUS_MCP_MONTE_CARLO_WRITE_SCOPE`, a comma-separated list of `kind:value`
terms with exact matching. One kind exists, `incident:<incidentId>`, matched against the
`incidentId` argument of both tools. An unset or empty scope refuses every write, and an unknown
kind fails at startup.

| Tool | Changes | Recoverable |
| --- | --- | --- |
| `montecarlo_incident_acknowledge` | Sets the alert's status to `ACKNOWLEDGED` (GraphQL `updateAlert(uuid, status)`). | `true` |
| `montecarlo_incident_resolve` | Sets the alert's status to `FIXED` (the same mutation; `AlertStatusInput` has no `RESOLVED`). | `true` |

## See also

- [Nimbus Connectors Overview](https://nimbus-agent.dev/user-guide/connectors/)
- [Nimbus Architecture Overview](https://nimbus-agent.dev/architecture-overview/)
- [HITL and Safety](https://nimbus-agent.dev/user-guide/hitl-and-safety/)

## License

AGPL-3.0
