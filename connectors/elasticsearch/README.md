# Elasticsearch / Kibana Connector

## What this is

Nimbus MCP connector for Elasticsearch / Kibana. This is a **Tier-3
"no-row-data"** connector: it indexes index **metadata only** — index names,
health (green/yellow/red), status (open/close), document counts, store sizes,
shard/replica counts, UUIDs, and the field names/types from each index's
mapping. It **never** fetches document, row, or hit data into the local index.
There is no `_search`, no `_doc`, no `_mget`, no `_sql`, and no `_scroll` — those
endpoints are forbidden by design, and the `assertNoRowDataTools` contract test
locks the metadata-only surface in.

## Install

Bundled with Nimbus — no separate install required.

## Quickstart

Elasticsearch uses its own credentials and a per-tenant host (self-hosted or
Elastic Cloud). Configure the connector with your cluster URL and an API key
(both keys are required). `nimbus connector auth elasticsearch` does not work for this connector — set the Vault keys directly.

```bash
nimbus vault set elasticsearch.url https://your-cluster.example.com:9200
nimbus vault set elasticsearch.api_key <your-elasticsearch-api-key>
nimbus ask "Which Elasticsearch indices are red?"
```

## Standalone

Outside the gateway there is no Vault: set these in the environment your MCP client starts the connector with.

| Variable | Required | What it holds |
| --- | --- | --- |
| `ELASTICSEARCH_URL` | yes | The cluster's address, with its scheme (`https://es.example.com:9200`). |
| `ELASTICSEARCH_API_KEY` | yes | An API key, sent as `Authorization: ApiKey <key>`. |

## Tools

- `elasticsearch_list` — list indices with health/status/counts (metadata only).
- `elasticsearch_get` — one index's field mapping (field names/types only).
- `elasticsearch_search` — substring search over index **names** (not documents).

## See also

- [Elasticsearch Connector Documentation](https://nimbus-agent.dev/user-guide/connectors/)
- [Nimbus Architecture Overview](https://nimbus-agent.dev/architecture-overview/)
- [HITL and Safety](https://nimbus-agent.dev/user-guide/hitl-and-safety/)

## License

AGPL-3.0
