# Datadog Connector

## What this is

First-party Nimbus MCP connector for [Datadog](https://www.datadoghq.com). It reads monitors and
incidents, and Datadog Cloud Cost: spend per day, cost metrics and tag keys, cost anomalies, cost
recommendations and budgets. It creates, changes and deletes cloud cost budgets. Each write goes
through the consent kit: in standalone mode every write is asked for, checked against the write
scope below, and recorded; in the gateway it is a write action that needs approval (`hitlRequired`
is `["write", "delete"]`).

Cost comes back as the shared cost row, recommendations as the shared recommendation and budgets as
the shared budget (`shared/cost-kit.ts`), each with Datadog's own fields beside them.

The gateway indexes and provides context from Datadog; that syncable lives in the Nimbus monorepo,
not here.

## Install

Bundled with Nimbus. No separate install is required. Standalone:
`npx @nimbus-dev/connectors datadog`.

## Quickstart

```bash
nimbus connector auth datadog
nimbus ask "Which services drove our cloud bill last week?"
```

The gateway injects the credentials as environment variables at spawn time; the connector itself
never touches the vault. The `DD_` variables are read on every call, the write scope once at startup.

| Variable | Required | Purpose |
| --- | --- | --- |
| `DD_API_KEY` | yes | Sent as the `DD-API-KEY` header. |
| `DD_APP_KEY` | yes | Sent as the `DD-APPLICATION-KEY` header. Both keys must be set; one alone is refused. The application key carries the permissions below. |
| `DD_SITE` | no | The Datadog site, e.g. `datadoghq.eu` or `us3.datadoghq.com`. Requests go to `https://api.<DD_SITE>`; defaults to `datadoghq.com`. |
| `NIMBUS_MCP_DATADOG_WRITE_SCOPE` | for writes, standalone | The write scope (see below). |

A read fails when Datadog has not started to answer after 15 seconds, or 60 when it is a query sent as a POST (cost,
recommendations, the budget check). A write has no timeout, since cutting it off would hide whether
it was applied. A read follows a redirect only to the same origin or the same
host's http to https upgrade, at most 3 hops; a write, and a read sent as a POST, refuses any.

## Tools

| Tool | Kind | Permission | Purpose |
| --- | --- | --- | --- |
| `datadog_monitor_list` | read | | List monitors (`GET /api/v1/monitor`). Takes no arguments. |
| `datadog_incident_list` | read | | List incidents (`GET /api/v2/incidents`), page size `limit` (integer 1 to 50, default 10). |
| `datadog_cost_list` | read | `timeseries_query`, `cloud_cost_management_read` | Spend per UTC day (`POST /api/v2/query/timeseries`, data source `cloud_cost`). Inputs: `metric`, `sinceMs`, `untilMs` (epoch ms; the last 7 days by default, at most 92), `groupBy` (up to 4 tag keys), `filters` (tag key to exact values; a leading `!` on the key leaves them out), `groupLimit` (1 to 500, default 50). |
| `datadog_cost_metric_list` | read | `cloud_cost_management_read` | The cost metrics with data in a `month` (`YYYY-MM`, default this one), by `provider`, and the month's dominant currency. |
| `datadog_cost_tag_key_list` | read | `cloud_cost_management_read` | The tag keys `groupBy` and `filters` take, by `metric`. |
| `datadog_cost_anomaly_list` | read | `cloud_cost_management_read` | `GET /api/v2/cost/anomalies`, by window, `state` (unresolved or resolved) and `providers`, paged with `limit` and `offset`. |
| `datadog_cost_anomaly_get` | read | `cloud_cost_management_read` | One anomaly by `anomalyId`. |
| `datadog_cost_recommendation_list` | read | `cloud_cost_management_read` | `POST /api/v2/cost/recommendations`, largest saving first, by `view` and `filter`, paged with `limit` and `cursor`. |
| `datadog_budget_list` | read | `cloud_cost_management_read` | `GET /api/v2/cost/budgets`: the budgets, without entries or spend. |
| `datadog_budget_get` | read | `cloud_cost_management_read` | One budget by `budgetId`, with its entries and this month's actual and forecast spend. |
| `datadog_budget_create` | write | `ccm_budget_write` | `PUT /api/v2/cost/budget`: `name`, `metric`, `filters`, `groupBy` (up to 2 tag keys) and `entries` (1 to 600 of `{ month: "YYYY-MM", amount, tags }`, whole amounts). Recoverable: a delete undoes it. A repeated call makes a second budget. |
| `datadog_budget_update` | write | `cloud_cost_management_read`, `ccm_budget_write` | Reads the budget, then writes it back whole with a new `name` or changed `entries`. Not recoverable; in standalone mode the budget is recorded before the write. |
| `datadog_budget_delete` | write | `cloud_cost_management_read`, `ccm_budget_write` | Reads the budget (an unknown id is refused), then `DELETE /api/v2/cost/budget/{budgetId}`, which also deletes its custom forecast. Not recoverable; in standalone mode the budget and the forecast's entries are recorded before the write. |

### Reading cost

- **The connector writes the query.** A caller gives a metric, tag keys and values, never query
  text, and each is checked before it goes in.
- **Only the largest groups come back.** Datadog returns every group. The connector keeps the
  `groupLimit` largest by absolute total and says how many it left out (`groupsLeftOut`) and what
  they add up to (`amountLeftOut`), so a cut list is never taken for the whole bill.
- **Only daily points are accepted.** Datadog may answer with a longer interval than the day asked
  for. That is an error here, not a week's cost under one date. If Datadog leaves out days without
  cost, a cost with no two days in a row looks the same and gets the same error; ask for one day at
  a time.
- **Metrics overlap.** Amortized, net and on-demand metrics are views of the same spend: do not add
  them together.
- The latest days are incomplete until the cloud provider's bill reaches Datadog.
- `currency` is null: Datadog names the unit (`attributes.unit`, e.g. dollar), not the currency.
- A tag key is named `tag:<key>` in a row's `groups`, the cost kit's tag convention.

### Recommendations are per day

Datadog states savings and costs per day, so `saving.period` is `day` and nothing is converted:
multiply by 30 for a month. The list is made again every day, so an `id` may change from one day to
the next; `resourceKey` names the resource.

### Budget updates send the whole budget

Datadog uses one call to create and to update a budget, and does not say whether an update merges
its entries or replaces them. So the update reads the budget first (an unknown id is refused, and
nothing is created), lays the given entries over the stored ones, and sends all of them. The costs
of that rule:

- an entry cannot be removed, and the metric, filters and grouping cannot be changed;
- a stored budget with an entry that cannot be read, or two entries for one month and tag set, is
  refused rather than written back with a gap;
- Datadog offers no version check, so a change someone else makes between the read and the write is
  overwritten. Updates of one budget through the same running connector take turns.

A create or update is checked by Datadog first (`POST /api/v2/cost/budget/validate`); nothing is
written when it finds a fault.

### What the API cannot do

Datadog has no public endpoint to change a recommendation's status or to dismiss an anomaly. Budget
alerts are Datadog monitors, and custom forecasts are not covered here.

### People are never shown

Who made or changed a budget, who dismissed an anomaly, and the organization id are left out of
every cost answer.

## Write scope

In standalone mode a write runs only on what `NIMBUS_MCP_DATADOG_WRITE_SCOPE` names, comma
separated: `site:<DD_SITE>` for a create (e.g. `site:datadoghq.com`, the default site) and
`budget:<budgetId>` for an update or a delete.

## Not verified against a live account

Every cost reply shape is written from Datadog's published OpenAPI (read 2026-12-22). In particular:
the query text with quoted and negated tag values, in a cost query and in a budget; whether a cost
point's time is in seconds or milliseconds (both are read); whether days without cost are sent as
null or left out; and whether the end of a budget's cost
window is exclusive. The anomaly, recommendation, metric and currency endpoints are Datadog
previews and may change. `bun run test:sandbox` checks the reads with `DD_API_KEY` and `DD_APP_KEY`
set, and the budget writes when `DATADOG_SANDBOX_COST_METRIC` names a cost metric too.

## See also

- [Nimbus Connectors Overview](https://nimbus-agent.dev/user-guide/connectors/)
- [Nimbus Architecture Overview](https://nimbus-agent.dev/architecture-overview/)
- [HITL and Safety](https://nimbus-agent.dev/user-guide/hitl-and-safety/)

## License

AGPL-3.0
