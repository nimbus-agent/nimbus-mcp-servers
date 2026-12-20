# Vantage Connector

## What this is

First-party Nimbus MCP connector for [Vantage](https://www.vantage.sh/), the cloud and SaaS cost
platform. It exposes four **read-only** tools that read cost data and active cost-saving
recommendations from the Vantage API v2 (`https://api.vantage.sh/v2`): `vantage_cost_list`,
`vantage_recommendation_list`, `vantage_cost_get` and `vantage_search`.

It never writes. Every request is a `GET`, the manifest declares no HITL action
(`hitlRequired` is `[]`), and the only network host is `api.vantage.sh`.

## Install

Bundled with Nimbus. No separate install is required.

## Quickstart

```bash
nimbus vault set vantage.api_token <your-read-only-vantage-token>

# Optional
nimbus vault set vantage.cost_report_token <report-token>
nimbus vault set vantage.workspace_token  <workspace-token>
nimbus vault set vantage.group_by         provider,service,region
```

The gateway injects the Vault keys as environment variables at spawn time; the connector itself
never touches the Vault. (The Vault keys are registered on the gateway side by the Nimbus release
that adds the Vantage syncable; this README lists the variables the connector reads.)

Create a **Read-only** API token in Vantage (Settings, API Access Tokens). Nimbus cannot check a
token's scope, so the read-only property rests on the token you create, not on the connector. The
connector sends `Authorization: Bearer <token>` and nothing but `GET`.

## Environment

| Variable | Required | Purpose |
| --- | --- | --- |
| `VANTAGE_API_TOKEN` | yes | The API token, sent as `Authorization: Bearer <token>`. |
| `VANTAGE_COST_REPORT_TOKEN` | no | Query costs through this saved cost report. When set and `VANTAGE_GROUP_BY` is not, the report's own groupings apply. |
| `VANTAGE_WORKSPACE_TOKEN` | no | Workspace to query. Vantage requires it when the API token spans several workspaces; it is ignored by `/costs` when a report token is set. |
| `VANTAGE_GROUP_BY` | no | Comma-separated groupings, for example `provider,service,region` or `tag:team`. Overrides the report's groupings. |

Without a report token and without `VANTAGE_GROUP_BY`, costs are grouped by
`provider,service,account_id`.

## Tools

| Tool | Purpose |
| --- | --- |
| `vantage_cost_list` | `GET /costs`, day-binned. Inputs: `sinceMs`, `untilMs` (epoch ms; UTC dates are sent, `untilMs` defaults to now), `limit` (1 to 5000, default 5000), `cursor`. Returns `{ items, nextCursor, skipped }`; each item is a shared cost row (below). `untilMs` before `sinceMs` is refused before any request. |
| `vantage_recommendation_list` | `GET /recommendations?status=active`. Inputs: `limit` (1 to 1000, default 1000), `cursor`. Returns `{ items, nextCursor, skipped }`; each item is a shared recommendation (below). |
| `vantage_cost_get` | `GET /cost_reports/{id}`: one cost report definition (title, workspace, saved groupings, filter, dates). Returns the raw body. |
| `vantage_search` | Substring search (description, type, service, provider, category) over the first 1000 active recommendations. Returns `{ matches }`, shared recommendations. |

`nextCursor` is the next page number, as a string, while Vantage's `links.next` is a non-empty
string, and `null` on the last page. The connector never fetches the `links.next` URL; the cursor is
only ever turned into a `page` query parameter, and a cursor that is not a page number is refused
before any request.

Costs and recommendations come back in the shapes every Nimbus cost connector uses
(`shared/cost-kit.ts`):

- A **cost row** is `{ date, amount, currency, groups, breakdown? }`: `date` the UTC day, `amount` a
  number, `currency` the three-letter code or `null`, and `groups` the row's dimensions as
  `{ name, value }`. The groups follow the effective grouping (`VANTAGE_GROUP_BY`; else, with no
  report token, `provider,service,account_id`; else the report's own) and then any other dimension
  by name. A requested `tag:<key>` is read from the row's `tags` array (or, when that is absent, the
  deprecated `tag` field for the first tag key) and has value `null` when the row does not carry the
  tag. Without a requested tag key, a row's `tag` string is an ordinary group named `tag`. Numeric
  `*_cost` / `*_amount` fields go to `breakdown`. A cost with no readable day or amount is counted in
  `skipped` and never returned.
- A **recommendation** is `{ id, provider, accountId, service, resource, description, type,
  category, saving: { amount, period, currency }, resourcesAffected, createdAt, documentationUrl,
  status }`. `id` is Vantage's token, `saving` is Vantage's monthly `potential_savings` (`period` is
  `month`) in `currency_code`, and `resource` is always `null` (Vantage reports only a count). A
  recommendation with no token is counted in `skipped`.

Values are returned whole: nothing is cut or escaped.

## Rate limits

Vantage allows 1,000 requests per hour, and the Cost Report endpoints 5 requests per 5 seconds
(<https://docs.vantage.sh/api/rate_limiting>). Whether `GET /costs` counts toward the second limit
is **unverified**, so the connector spaces `GET /costs` requests at least 1.2 seconds apart
regardless. The first `429` on any endpoint ends the call with an error that names the reset time
from the `x-rate-limit-reset` header (unix seconds) or says it is unknown. The connector does not
retry.

## UNVERIFIED facts

The test fixtures are shaped from Vantage's published OpenAPI file
(<https://api.vantage.sh/v2/oas_v3.json>) and its documented examples. They are not recordings of a
live account, and no request has been made to one. These facts are therefore unconfirmed:

- `Authorization: Bearer <token>` is from Vantage's authentication docs page. The OpenAPI file
  declares only an `oauth2` scheme.
- `start_date` and `end_date` are documented as "ISO 8601 formatted" strings with no declared
  format. The connector sends `YYYY-MM-DD` (UTC). `end_date` is always sent; `start_date` only when
  `sinceMs` is given.
- `GET /costs` with neither a report token nor a filter is rejected with HTTP 400. With no cost
  report token the connector therefore sends `filter=()` (an empty VQL filter: all costs in the
  workspace) beside `workspace_token` when set, and `provider,service,account_id` groupings. Verified
  against one live account whose only data was one provider; not yet seen across several providers.
  With a report token no `filter` is sent.
- The `x-rate-limit-reset` header and the 1.2 s pacing assumption come from the rate-limiting docs
  page; a `429` is not listed in the operation's responses.
- The `vantage_search` tool sees only the first 1000 active recommendations (one request).

## See also

- [Nimbus Connectors Overview](https://nimbus-agent.dev/user-guide/connectors/)
- [Nimbus Architecture Overview](https://nimbus-agent.dev/architecture-overview/)

## License

AGPL-3.0
