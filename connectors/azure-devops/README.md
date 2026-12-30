# Azure DevOps Connector

## What this is

First-party Nimbus MCP connector for tickets (work items) of
[Azure DevOps](https://azure.microsoft.com/products/devops). It reads one ticket and the ticket types
of a project, and offers five owner-approved writes: create a ticket, comment on one, change its
title or description, set its state, and assign it. Nothing is deleted.

It is about Azure DevOps Services (`https://dev.azure.com`), not the server version a company runs
itself, and not about Azure's cloud resources: that is the `azure` connector.

## Install

Part of `@nimbus-dev/connectors`: run it standalone with `nimbus-connector azure-devops`.

## Quickstart

The launcher needs [Bun](https://bun.sh) installed. The token is a personal access token of one
organization with the right **Work Items (Read)**, or **Work Items (Read & write)** for the writes;
it needs no other right.

In bash or zsh, paste the token at the empty line and press Enter, so it stays out of your history:

```bash
read -rs AZURE_DEVOPS_TOKEN

claude mcp add --scope user nimbus-azure-devops --env "AZURE_DEVOPS_ORG=contoso" \
  --env "AZURE_DEVOPS_TOKEN=$AZURE_DEVOPS_TOKEN" -- npx -y @nimbus-dev/connectors azure-devops
```

| Variable | Required | Purpose |
| --- | --- | --- |
| `AZURE_DEVOPS_ORG` | yes | The organization's name: `contoso` for `https://dev.azure.com/contoso`. |
| `AZURE_DEVOPS_TOKEN` | yes | A personal access token, sent as `Authorization: Basic` to `https://dev.azure.com` only. |
| `AZURE_DEVOPS_PROJECTS` | no | A JSON list of project names, such as `["Payments", "Web Shop"]`. Nothing in another project is changed or shown. A ticket is asked for by its number alone, so it has to be read before its project is known; then it is refused, without a word about it. Unset means every project the token can see; a list that cannot be read refuses every call. |
| `NIMBUS_MCP_AZURE_DEVOPS_WRITE_SCOPE` | standalone writes only | The write allow-list; see [The writes](#the-writes). Unset means no write is authorised. |

The write allow-list is read at start, the other three on every call. The host is fixed. No redirect is followed, so the token never goes
along with one. Azure DevOps answers a token it does not accept with a redirect to its sign-in page
as often as with a 401: both are reported as "sign in again". Requests time out after 15 seconds.

## Tools

| Tool | Purpose |
| --- | --- |
| `azure_devops_ticket_get` | One ticket by `ticketId`: `revision`, project, type, title, state, assignee, description (cut at 16,384 characters, with its whole length), comment count and the page a person opens. |
| `azure_devops_ticket_type_list` | The types of `project` that are in use, each with its states. |
| `azure_devops_ticket_create` (write) | Create a ticket: `project`, `type` and `title`, optional `description`. |
| `azure_devops_ticket_comment_add` (write) | Add a comment (`body`) to `ticketId`. |
| `azure_devops_ticket_update` (write) | Replace the `title`, the `description` or both. |
| `azure_devops_ticket_state_set` (write) | Set `state` to one the ticket's type has, spelled exactly. |
| `azure_devops_ticket_assign` (write) | Assign the ticket to one person by sign-in address (`assignee`), or to nobody with `""`. |

A bug's `description` is its **repro steps**: that is where the form of a bug keeps its text, and it
shows no description. The answers name the field that was read or written.

Texts are Markdown; `format: "html"` writes HTML instead. They are passed on as given, including a
mention or an image from another site.

### The writes

All five need owner approval. A new ticket and a comment are declared recoverable, because a person
can delete them in Azure DevOps. The other three overwrite something, so each reads the ticket
first, shows the old and the new value in the approval prompt, and keeps the whole old value in the
audit record (when `NIMBUS_MCP_AUDIT_LOG` is set), from which it can be put back. The value is read
for the record right after the approval; if just that read fails, the change is still made and the
record says that the old value could not be read.

- **What is changed is what was shown.** The three changes need the `revision` that
  `azure_devops_ticket_get` gave. If anybody changed the ticket since, nothing is asked and nothing
  is changed; the request itself carries the same number, so Azure DevOps refuses it too when the
  ticket changes at the last moment.
- **A comment** has no such number. The ticket's title and project are read again after the approval
  and must still be the same; a change in the moment between that and the comment is not noticed.
- **A person** is named by sign-in address. Azure DevOps refuses one it does not know.
- The rules of the project's process always apply: this connector never asks to bypass them.
- Nothing is sent twice. A failure says whether nothing was changed or the change may have been
  applied.
- `confirmed` is `true` when Azure DevOps' answer shows the new title, state or assignee. Of a new
  description only the format is compared, since Azure DevOps may clean its HTML.

Outside the gateway, scope them with `NIMBUS_MCP_AZURE_DEVOPS_WRITE_SCOPE`, a comma-separated list
of exact terms:

| Write | Scope term it needs |
| --- | --- |
| `azure_devops_ticket_create` | `project:<name>`, the `project` argument |
| the other four | `ticket:<ticketId>` |

## See also

- [Nimbus Connectors Overview](https://nimbus-agent.dev/user-guide/connectors/)
- [Nimbus Architecture Overview](https://nimbus-agent.dev/architecture-overview/)
- [HITL and Safety](https://nimbus-agent.dev/user-guide/hitl-and-safety/)

## License

AGPL-3.0
