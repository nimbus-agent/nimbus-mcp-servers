# Vantage Connector

## What this is

First-party Nimbus MCP connector for [Vantage](https://www.vantage.sh/), the cloud and SaaS cost
platform. It reads cost data, active cost-saving recommendations, budgets and cost anomaly alerts
from the Vantage API v2 (`https://api.vantage.sh/v2`), and creates, updates and deletes budgets.

Eight tools are reads, and every request they make is a `GET`. The three budget writes go through
the consent gate: in a Nimbus gateway they need the gateway's approval, and standalone they are
listed only to a client that can ask a human, and only for targets in
`NIMBUS_MCP_VANTAGE_WRITE_SCOPE`. The manifest declares `write` and `delete` HITL actions, and the
only network host is `api.vantage.sh`.

## Install

Bundled with Nimbus. No separate install is required.

## Quickstart

```bash
nimbus vault set vantage.api_token <your-vantage-api-token>

# Optional
nimbus vault set vantage.cost_report_token <report-token>
nimbus vault set vantage.workspace_token  <workspace-token>
nimbus vault set vantage.group_by         provider,service,region
```

The gateway injects the Vault keys as environment variables at spawn time; the connector itself
never touches the Vault. (The Vault keys are registered on the gateway side by the Nimbus release
that adds the Vantage syncable; this README lists the variables the connector reads.)

Create an API token in Vantage (Settings, API Access Tokens). A **Read** token is enough for the
reads; the budget writes need a token with the **Write** scope, and Vantage refuses them with a 403
otherwise (the error says so). Nimbus cannot check a token's scope, so a Read token is how you keep
this connector from changing anything in Vantage. The connector sends
`Authorization: Bearer <token>`.

## Environment

| Variable | Required | Purpose |
| --- | --- | --- |
| `VANTAGE_API_TOKEN` | yes | The API token, sent as `Authorization: Bearer <token>`. |
| `VANTAGE_COST_REPORT_TOKEN` | no | Query costs through this saved cost report. When set and `VANTAGE_GROUP_BY` is not, the report's own groupings apply. |
| `VANTAGE_WORKSPACE_TOKEN` | no | Workspace to query. Vantage requires it when the API token spans several workspaces; it is ignored by `/costs` when a report token is set. It is also the workspace a budget create uses when the call names none. |
| `NIMBUS_MCP_VANTAGE_WRITE_SCOPE` | for writes, standalone | Comma-separated targets the writes may touch: `workspace:<workspaceToken>` for a create, `budget:<budgetToken>` for an update or delete. Unset, every write is refused. |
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
| `vantage_budget_list` | `GET /budgets`, in `VANTAGE_WORKSPACE_TOKEN`'s workspace when set. Inputs: `limit` (1 to 1000, default 1000), `cursor`. Returns `{ items, nextCursor, skipped }`; each item is a budget (below), with `actualSpend` null, since the list carries no performance series. |
| `vantage_budget_get` | `GET /budgets/{budgetToken}?include_performance=true`: one budget, with `actualSpend` from the performance series. |
| `vantage_anomaly_alert_list` | `GET /anomaly_alerts`. Inputs: `sinceMs`, `untilMs` (each sent as a UTC timestamp only when given), `provider`, `service`, `costReportToken`, `limit` (1 to 1000), `cursor`. Returns `{ items, nextCursor, skipped }`; each item is an alert (below). |
| `vantage_anomaly_alert_get` | `GET /anomaly_alerts/{alertToken}`: one alert. |
| `vantage_budget_create` | **Write.** `POST /budgets`. Inputs: `name`, `periods` (1 to 60 of `{ startDate, endDate?, amount }`, `YYYY-MM-DD` UTC days, none overlapping (sharing only a boundary day is allowed), no end meaning open-ended), `workspaceToken` (else `VANTAGE_WORKSPACE_TOKEN`; one is required), `costReportToken`, `type` (`cost` or `usage`), `unit` (usage budgets only), `cadence` (`{ startsAt, intervalCount, intervalUnit: day\|week\|month\|year }`, fixed after creation). Returns `{ ok, budget }`. |
| `vantage_budget_update` | **Write.** `PUT /budgets/{budgetToken}`. Inputs: `budgetToken` and at least one of `name`, `costReportToken`, `periods`; a field not given is left as it is. Send the complete period list (see below). Returns `{ ok, budget }`. The budget as it was is recorded first, standalone. |
| `vantage_budget_delete` | **Write.** `DELETE /budgets/{budgetToken}`. Returns `{ ok, budgetToken }`. The budget as it was is recorded first, standalone. |

A token a tool takes (`budgetToken`, `alertToken`, `workspaceToken`, `costReportToken`) is letters,
digits, `_` and `-` only, so nothing else can reach a URL path. A write whose input cannot be right
(overlapping or reversed periods, a day that does not exist, a create with no workspace, an
update with nothing to change) is refused before any request. A write is never retried: Vantage has
no idempotency key. A redirect on a write is refused, and the error says the write may or may not
have been applied. When Vantage's reply to a successful write cannot be read, the result is
`{ ok: true, budget: null }`: the write was made.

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
- A **budget** is the shared `{ name, type, period, limit, unit, currency, actualSpend,
  forecastedSpend, startDate, endDate }` plus Vantage's `token`, `costReportToken`,
  `workspaceToken`, every `periods` entry `{ startDate, endDate, amount }` and the `cadence`
  `{ startsAt, intervalCount, intervalUnit }`. `limit`, `startDate` and `endDate` describe the
  current period: the one covering today (UTC), the latest-starting if several do, else the next
  one to start, else the latest past one. `actualSpend` is the actual spend on the latest performance day inside that period. `period`
  is the cadence as `<count> <unit>`. `currency` and `forecastedSpend` are always `null`: Vantage
  budgets carry neither. An amount Vantage sends as a string that does not spell a number is `null`.
- An **anomaly alert** is `{ token, createdAt, alertedAt, category, provider, service, amount,
  previousAmount, sevenDayAverage, status, feedback, resources, costReportToken }`, the amounts as
  numbers. `status` and `feedback` are Vantage's own values; this connector cannot change them.

Values are returned whole: nothing is cut or escaped.

## Rate limits

Vantage allows 10,000 requests per hour, and the Cost Report endpoints 5 requests per 5 seconds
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
- The budget and anomaly alert shapes, and the write requests, are from the OpenAPI file (read
  2026-12-21); no write has been made against a live account.
- Whether `vantage_budget_update`'s `periods` replaces the budget's period list or merges into it is
  not documented. Send the complete list. For this reason an update is not marked undoable.
- Whether a period's `end_at` is inclusive or exclusive is not documented. The connector refuses
  only periods that overlap by more than one boundary day, and leaves that day to Vantage.
- The anomaly alert `status` values are not listed in the OpenAPI file, which is why there is no
  status write yet.
- The body of a `DELETE /budgets/{token}` reply (documented as 204, no content) is not read.
- `start_date` and `end_date` on `/anomaly_alerts` are sent as full UTC timestamps; whether Vantage
  also reads a bare date there is not documented.

## See also

- [Nimbus Connectors Overview](https://nimbus-agent.dev/user-guide/connectors/)
- [Nimbus Architecture Overview](https://nimbus-agent.dev/architecture-overview/)

## License

AGPL-3.0
