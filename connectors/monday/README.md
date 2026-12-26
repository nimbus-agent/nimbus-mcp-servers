# monday.com Connector

## What this is

First-party Nimbus MCP connector for [monday.com](https://monday.com). It reads boards, items and
users, and offers five owner-approved writes: create an item, comment on one, change its name or a
text, long text or date column, set its status, and assign it. Nothing is deleted or archived, and
no board, column or status label is ever created.

## Install

Part of `@nimbus-dev/connectors`: run it standalone with `nimbus-connector monday`. The Nimbus
gateway does not sign in to monday.com or index it yet.

This connector is new: it follows monday.com's documentation and has not been checked against a real
account yet. Try it on a test board first.

## Quickstart

The launcher needs [Bun](https://bun.sh) installed.

In bash or zsh, paste the token at the empty line and press Enter, so it stays out of your history:

```bash
read -rs MONDAY_API_TOKEN

claude mcp add --scope user nimbus-monday --env "MONDAY_API_TOKEN=$MONDAY_API_TOKEN" \
  -- npx -y @nimbus-dev/connectors monday
```

| Variable | Required | Purpose |
| --- | --- | --- |
| `MONDAY_API_TOKEN` | yes | A personal API token, sent as the bare `Authorization: <token>` header. A personal token can do everything its user can: monday.com has no narrower one. Read on every call. |
| `NIMBUS_MCP_MONDAY_WRITE_SCOPE` | standalone writes only | The write allow-list; see [The writes](#the-writes). Unset means no write is authorised. |

Every request is a POST to `https://api.monday.com/v2` (the host is fixed) with `API-Version:
2026-10`. A redirect is refused, so the token never follows one. Requests time out after 15
seconds. A reply that carries `errors` is a failure even with HTTP 200 and some data; a rate or
complexity refusal says when to try again when monday.com does.

monday.com limits API calls per **account** per day (200 on the free plan, 1,000 on Standard),
shared with everyone and everything in the company. Every tool call here counts against it.

## Tools

| Tool | Purpose |
| --- | --- |
| `monday_board_list` | One page of boards: `limit` 1-100 (default 25), `page` from 1. Document and custom-object boards are left out. |
| `monday_board_get` | One board by `boardId`: groups, columns, and each status column's labels with their ids and which mean done. |
| `monday_item_list` | A board's items, most recently changed first: `limit` 1-100 (default 50), and the `cursor` of the page before. Subitems are not listed. |
| `monday_item_get` | One item by `itemId`: board, every column with its title, type and value, status labels, subitems and the latest 20 comments. |
| `monday_user_search` | Users by name, or by exact address when `query` holds an `@`: id, name and email. |
| `monday_item_create` (write) | Create an item: `boardId` and `name`, optional `groupId`. |
| `monday_comment_add` (write) | Add a comment (`body`, read by monday.com as HTML) to `itemId`. |
| `monday_item_update` (write) | Replace one value: `itemId`, `columnId` (`name`, or a text, long text or date column) and `value`. |
| `monday_item_status_set` (write) | Set status column `columnId` to the existing label `labelId`. |
| `monday_item_assign` (write) | Set people column `columnId` to exactly `userIds` and `teamIds`. |

Each comment is cut at 16,384 characters, and the reply says so where it happened.

### The writes

All five declare `hitlRequired: ["write"]` and need owner approval. A create and a comment are
declared recoverable. The other three are not: each reads the item first, shows what is there in the
approval prompt, and keeps it in the audit record (when `NIMBUS_MCP_AUDIT_LOG` is set).

- **Assigning replaces everyone** in the column. The prompt lists who is there now; name those who
  should stay. An empty `userIds` with no `teamIds` empties the column.
- **A status** is set only to a label the board has and has not deactivated.
- **A date** is `YYYY-MM-DD`, optionally with ` HH:MM:SS` in UTC; `""` empties it.
- If the item, or the column to be changed, is no longer as the prompt showed it when you approve,
  nothing is changed and you are asked to call again. monday.com has no conditional write, so a
  change in the moment between that last check and the write is not noticed.
- When no reply comes to a column write, it is sent once more: setting the same value twice does no
  harm. A create or a comment is never sent twice, because monday.com does not always recognise the
  repeat (`Idempotency-Key`) and could add it again; read the board back first. Nothing is sent
  again after an error reply.
- A failure says whether the change was not applied or may have been.
- After a column write, `confirmed` is `true` only when monday.com's answer shows the new value. On a
  multi-level board, a write to a rolled-up cell of a parent item is accepted and changes nothing.

Outside the gateway, scope them with `NIMBUS_MCP_MONDAY_WRITE_SCOPE`, a comma-separated list of
exact terms:

| Write | Scope term it needs |
| --- | --- |
| `monday_item_create` | `board:<boardId>` |
| the other four | `item:<itemId>` |

Not run against a live monday.com account: requests and replies follow the documentation at
developer.monday.com.

## See also

- [Nimbus Connectors Overview](https://nimbus-agent.dev/user-guide/connectors/)
- [Nimbus Architecture Overview](https://nimbus-agent.dev/architecture-overview/)
- [HITL and Safety](https://nimbus-agent.dev/user-guide/hitl-and-safety/)

## License

AGPL-3.0
