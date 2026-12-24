# Local DB Schema / Saved Queries Connector

## What this is

Nimbus MCP connector for **local database tooling** (the Tier-5 local connector
class). It indexes the saved SQL queries and schema scripts that desktop DB tools
— **DBeaver, DataGrip, pgAdmin** — keep on disk as `.sql` files, as
`localdb:saved_query` items. This enables semantic recall of *"that one SQL query
I wrote last month"* across your local query history.

By design this connector is a **pure, local filesystem read**:

- **No database connection** — it never connects to a database.
- **No query execution** — it never runs any SQL.
- **No binary spawn** — it reads files only.

Each indexed item carries the SQL text (capped) plus lightweight metadata: the
relative path, referenced table/view names (heuristic), statement count, and size.

## Install

Bundled with Nimbus — no separate install required. No runtime dependencies
beyond the MCP SDK.

## Quickstart

Point the connector at the directory your DB tool stores scripts/consoles in (for
example DBeaver project script folders, or a DataGrip `consoles/` directory).
Configure the connector, then query. `nimbus connector auth localdb` does not work for this connector — set the Vault keys directly.

```bash
nimbus vault set localdb.scripts_dir /path/to/your/db-tool/scripts
nimbus ask "find the SQL query I wrote that joins orders and customers"
```

The configured scripts directory (`localdb.scripts_dir`) is added to the sandbox
filesystem read allow-list at spawn time; the connector has no network access.

## Standalone

Outside the gateway there is no Vault: set these in the environment your MCP client starts the connector with.

| Variable | Required | What it holds |
| --- | --- | --- |
| `LOCALDB_SCRIPTS_DIR` | yes | The folder of saved `.sql` files. It must exist. |

## Tools

- `localdb_list` — list saved SQL queries (relative path, title, size, line count, SQL text). A
  file over 2 MiB is not read; it is named under `skipped`, here and in `localdb_search`.
- `localdb_get` — fetch one saved query by its relative path. Only a `.sql` file is read. `item: null`
  when no query is at the path; a file over 2 MiB is an error that says so.
- `localdb_search` — substring search over query title / path / SQL text.

## See also

- [Connector Documentation](https://nimbus-agent.dev/user-guide/connectors/)
- [Nimbus Architecture Overview](https://nimbus-agent.dev/architecture-overview/)
- [HITL and Safety](https://nimbus-agent.dev/user-guide/hitl-and-safety/)

## License

AGPL-3.0
