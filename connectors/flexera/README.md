# Flexera One Connector

## What this is

First-party Nimbus MCP connector for [Flexera One](https://www.flexera.com/products/flexera-one)
Cloud Cost Optimization. It reads cloud spend, billing centers, cost anomalies, recommendations and
budgets. It creates, changes and deletes budgets and sets the status of a recommendation. Each write
goes through the consent kit: in standalone mode every write is asked for, checked against the write
scope below, and recorded (in a file only when `NIMBUS_MCP_AUDIT_LOG` is set, else in MCP log messages
a client may not keep); in the gateway it is a write action that needs approval (`hitlRequired` is
`["write", "delete"]`).

Cost comes back as the shared cost row, recommendations as the shared recommendation and budgets as
the shared budget (`shared/cost-kit.ts`), each with Flexera's own fields beside them.

The gateway indexes cost from Flexera; that syncable lives in the Nimbus monorepo, not here.

## Install

Bundled with Nimbus. No separate install is required. Standalone:
`npx @nimbus-dev/connectors flexera`.

## Quickstart

```bash
nimbus connector auth flexera
nimbus ask "Which services drove our cloud bill last week?"
```

The gateway injects the credential as an environment variable at spawn time; the connector itself
never touches the vault. The variables are read on every call, the write scope once at startup.

| Variable | Required | Purpose |
| --- | --- | --- |
| `FLEXERA_REFRESH_TOKEN` | yes | A Flexera One API refresh token of a user. Sent only to the region's login host, in the body of the login. |
| `FLEXERA_ORG_ID` | yes | The organization's id, the number in the address of Flexera One's pages. |
| `FLEXERA_REGION` | no | `us` (default), `eu` or `au`: where the organization is hosted. Any other value is refused. |
| `NIMBUS_MCP_FLEXERA_WRITE_SCOPE` | for writes, standalone | The write scope (see below). |

The refresh token is exchanged for an access token, which lives about an hour: the connector keeps it
in memory until a minute before it ends, and gets a new one after Flexera refuses it. The hosts are
fixed per region, so no setting or argument can send a token anywhere else. A failed login is reported
without Flexera's reply, which could repeat the token.

A read fails when Flexera has not answered in full after 60 seconds, or 15 for a login. A write has no
limit of the connector's own, since cutting it off would hide whether it was applied; the runtime ends
one that gets no answer after some minutes, and the error says that the change may have been made. A `GET` follows a redirect only to
the same origin or the same host's http to https upgrade, at most 3 hops; a login, a cost query and a
write refuse any.

## Tools

| Tool | Kind | Purpose |
| --- | --- | --- |
| `flexera_cost_list` | read | Spend per day or month (`POST costs/aggregated`). Inputs: `granularity`, `groupBy` (up to 4 dimensions), `filters` (dimension to values; a leading `!` leaves them out), `metric`, `billingCenterIds`, `sinceMs`, `untilMs` (epoch ms), `groupLimit` (1 to 500, default 50). |
| `flexera_cost_dimension_list` | read | What cost can be grouped and filtered by. |
| `flexera_cost_metric_list` | read | The metrics the organization's cost data has. |
| `flexera_billing_center_list` | read | The billing centers this user can see, by `nameContains`. |
| `flexera_cost_anomaly_list` | read | Days on which spend left its usual range (`POST anomalies/report`), furthest from the average first. |
| `flexera_recommendation_list` | read | Recommendations, largest saving first, by `status`, `type`, `vendor`, `accountId`, `billingCenterId` and `minSaving`, paged with `limit` and `cursor`. |
| `flexera_recommendation_get` | read | One recommendation by `recommendationId`. |
| `flexera_budget_list` | read | Budgets, without their amounts. |
| `flexera_budget_get` | read | One budget by `budgetId`, with its segments. |
| `flexera_budget_report_get` | read | One budget against actual spend, by month and dimension. |
| `flexera_budget_create` | write | `POST budgets`: `name`, `metric`, `dimensions`, `yearMonths`, `segments` (whole amounts), `filters`. Recoverable: a delete undoes it. A repeated call makes a second budget. |
| `flexera_budget_update` | write | Reads the budget, then `PUT budgets/{id}` with a new `name` or changed `amounts`. Not recoverable; in standalone mode the budget is recorded before the write. |
| `flexera_budget_delete` | write | Reads the budget (an unknown id is refused), then `DELETE budgets/{id}`. Not recoverable; in standalone mode the budget is recorded before the write. |
| `flexera_recommendation_update` | write | Reads the recommendation, then `PUT recommendations/updatestatus` with `active`, `snoozed` or `rejected`. Not recoverable; in standalone mode the earlier status is recorded before the write. |

### Reading cost

- **A daily query covers at most 31 days and a monthly one 24 months**, Flexera's own limits.
- **Without `billingCenterIds`, everything the user may see is counted**: the connector reads the list
  and asks for the centers with none above them. Flexera refuses a center together with its ancestor.
- **Only the largest groups come back.** The connector keeps the `groupLimit` largest by absolute
  total and says how many it left out (`groupsLeftOut`) and what they add up to (`amountLeftOut`).
- **An incomplete answer says so.** `rowsTruncated` means Flexera cut its reply (the connector asks
  for up to 100,000 rows), `stillLoading` that Flexera had not finished preparing it.
- `currency` is the organization's setting, null when the user may not read it.
- A tag dimension is `tag_<key>` in Flexera and `tag:<key>` in a row; either is taken.

### Anomalies are computed for each call

Flexera keeps no list of anomalies: the report is worked out over the window asked for. It ends the
day before yesterday by default, since the last two days are still being billed and would look like a
drop.

### Budget updates send the whole budget

Flexera replaces a budget with what it is sent. So an update reads the budget first, lays the change
over it, and sends all of it back. The costs of that rule:

- a segment cannot be removed, and the months, dimensions, metric, filter and forecasts cannot be
  changed; a new segment needs every month;
- a budget that cannot be read exactly is refused, never written back in part;
- Flexera offers no version check, so a change someone else makes between the read and the write can
  be overwritten. Updates of one budget through the same running connector take turns.

Amounts given to a write are whole, because the sealed consent request cannot carry a fraction.
Stored fractions are sent back as they were. When a write's outcome is unknown, the error says to
read it back before retrying.

In standalone mode the budget is recorded before an update or a delete. When that read fails, the
record says so and the write is still attempted, as for every connector; both writes read the budget
again themselves, and stop when they cannot. The record is made before the write waits its turn: when
two approved writes on one budget overlap, the later one's record can show the budget as it was before
the earlier one.

### Not covered

Flexera's policies, rule-based dimensions, billing center changes, commitment and savings reports,
cloud resources themselves, and Flexera's other products (IT Asset Management, SaaS Management).
A recommendation's status changes only how Flexera shows it: nothing is applied in the cloud. A
`realized` recommendation is refused, since that status cannot be set back.

### People are not shown

Who made or changed a budget is never returned or recorded. Neither are the tags of a recommendation's
resource, its details, or the reason someone gave earlier for its status. A `reason` given to
`flexera_recommendation_update` is recorded in standalone mode, as every argument of a write is, from
the moment approval is asked for. Names an organization gives its own
billing centers, budgets, accounts, resources and dimension values are shown.

## Write scope

In standalone mode a write runs only on what `NIMBUS_MCP_FLEXERA_WRITE_SCOPE` names, comma separated:
`org:<FLEXERA_ORG_ID>` for a budget create, `budget:<budgetId>` for an update or a delete, and
`recommendation:<recommendationId>` for a recommendation status.

## Not verified against a live account

Every reply shape is written from Flexera's published API files (read 2026-12-22) and is UNVERIFIED.
In particular: what a `202` reply to a cost query holds; how a budget report is grouped when `groupBy`
is left out; and which of the metrics an organization has. `bun run test:sandbox` checks the reads
with `FLEXERA_REFRESH_TOKEN` and `FLEXERA_ORG_ID` set, and the budget writes when
`FLEXERA_SANDBOX_BUDGET` is set (to anything) too: it makes one throwaway budget for next year and
deletes it. The recommendation status has no live test, since its earlier reason could not be put back.

## See also

- [Nimbus Connectors Overview](https://nimbus-agent.dev/user-guide/connectors/)
- [Nimbus Architecture Overview](https://nimbus-agent.dev/architecture-overview/)
- [HITL and Safety](https://nimbus-agent.dev/user-guide/hitl-and-safety/)

## License

AGPL-3.0
