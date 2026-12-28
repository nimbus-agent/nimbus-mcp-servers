# CloudHealth Connector

## What this is

First-party Nimbus MCP connector for [CloudHealth](https://help.cloudhealthtech.com/)
(VMware Tanzu CloudHealth, by Broadcom). It reads cloud spend, perspectives, budgets, cost anomalies
and rightsizing recommendations. It creates, changes and deletes budgets and gives feedback on cost
anomalies. Each write goes through the consent kit: in standalone mode every write is asked for,
checked against the write scope below, and recorded (in a file only when `NIMBUS_MCP_AUDIT_LOG` is
set, else only as a line on stderr, which a client may not keep); in the gateway it is a write action
that needs approval (`hitlRequired` is `["write", "delete"]`).

Cost comes back as the shared cost row, recommendations as the shared recommendation and budgets as
the shared budget (`shared/cost-kit.ts`), each with CloudHealth's own fields beside them.

The gateway indexes cost from CloudHealth; that syncable lives in the Nimbus monorepo, not here.

## Install

Bundled with Nimbus. No separate install is required. Standalone:
`npx @nimbus-dev/connectors cloudhealth`.

## Quickstart

```bash
nimbus connector auth cloudhealth
nimbus ask "Which accounts drove our cloud bill last week?"
```

The gateway injects the credential as an environment variable at spawn time; the connector itself
never touches the vault. The key is read on every call, the write scope once at startup.

| Variable | Required | Purpose |
| --- | --- | --- |
| `CLOUDHEALTH_API_KEY` | yes | The API key of a CloudHealth user. Sent as a bearer token to `https://chapi.cloudhealthtech.com` (cost, perspectives), and exchanged at `https://apps.cloudhealthtech.com/graphql` for an access token (budgets, anomalies, rightsizing). |
| `NIMBUS_MCP_CLOUDHEALTH_WRITE_SCOPE` | for writes, standalone | The write scope (see below). |

An access token lives 15 minutes: the connector keeps it in memory for at most 14, and gets a new
one after CloudHealth refuses it. The key is never put in a URL, and a failed login is reported
without CloudHealth's reply, which could repeat the key.

A read fails when CloudHealth has not started to answer after 60 seconds, or 15 for a login. A write
has no timeout, since cutting it off would hide whether it was applied. A `GET` follows a redirect
only to the same origin or the same host's http to https upgrade, at most 3 hops; every GraphQL
request, a login and a write among them, refuses any.

## Tools

| Tool | Kind | Purpose |
| --- | --- | --- |
| `cloudhealth_cost_list` | read | Spend per day or month (`GET /olap_reports/cost/history`). Inputs: `granularity` (`daily` or `monthly`), `groupBy` (up to 2 dimensions), `filters` (dimension to member names; a leading `!` leaves them out), `sinceMs`, `untilMs` (epoch ms), `groupLimit` (1 to 500, default 50). |
| `cloudhealth_cost_dimension_list` | read | What cost can be grouped and filtered by, perspectives included; with `dimension`, its members. |
| `cloudhealth_perspective_list` | read | `GET /v1/perspective_schemas`: the active perspectives, or all with `includeArchived`. |
| `cloudhealth_perspective_get` | read | One perspective by `perspectiveId`: its rules, merges and groups. |
| `cloudhealth_cost_anomaly_list` | read | GraphQL `costAnomalies` of the last 90 days, newest first, by `cloud` and `status`; `limit` 1 to 200, default 50. |
| `cloudhealth_cost_anomaly_get` | read | One anomaly by `anomalyId`. |
| `cloudhealth_recommendation_list` | read | GraphQL `rightsizingRecommendations` for one `assetType` (EC2, RDS, EBS, S3 or Azure VM), largest saving first, by `evaluationDuration`, paged with `limit` and `cursor`. |
| `cloudhealth_budget_list` | read | GraphQL `budgets`: id, name and cloud. |
| `cloudhealth_budget_get` | read | One budget by `budgetId`, with its monthly entries. |
| `cloudhealth_budget_create` | write | GraphQL `createBudget`: `name`, `cloud`, `fiscalStart`, `entries` (whole amounts, all 12 months, optionally per perspective group), `useAmortization`, `useRollover`. Recoverable: a delete undoes it. A repeated call makes a second budget. |
| `cloudhealth_budget_update` | write | Reads the budget, then GraphQL `updateBudget` with a new `name`, `useAmortization`, `useRollover` or changed `entries`. Not recoverable; in standalone mode the budget is recorded before the write. |
| `cloudhealth_budget_delete` | write | Reads the budget (an unknown id is refused), then GraphQL `delete`. Not recoverable; in standalone mode the budget is recorded before the write. |
| `cloudhealth_cost_anomaly_feedback_update` | write | Reads the anomaly, then GraphQL `saveAnomalyFeedback` with `YES`, `NO` or `EXPECTED`. Not recoverable; in standalone mode the earlier answers are recorded before the write. |

### Reading cost

- **The report's range is fixed.** Daily cost covers the last 31 days, ending yesterday; monthly
  cost the last 12 months, the current one incomplete. `coveredFrom` and `coveredTo` say what came
  back, and a window wholly outside it is an error, not an empty list.
- **Only the largest groups come back.** The connector keeps the `groupLimit` largest by absolute
  total and says how many it left out (`groupsLeftOut`) and what they add up to (`amountLeftOut`).
- **CloudHealth's own total is beside the rows.** `reportTotal` is what CloudHealth totals for the
  same dates. When the rows and `amountLeftOut` do not add up to it, a dimension's members overlap
  or some cost has no member.
- **Filters take member names, rows show labels.** `cloudhealth_cost_dimension_list` gives both, and a
  row's `attributes` has the names: two accounts can share a label.
- `currency` is null everywhere: CloudHealth's replies name none.

### Rightsizing savings are per month

`saving.period` is `month`. For EC2, RDS, EBS and Azure VMs the saving compares list prices
(`savingBasis` is `list price`): discounts and reservations are not counted, so the real saving can
be much smaller. For S3 it is `actual cost`. Azure's `accountId` is read from the VM's resource id,
because CloudHealth gives its own number there.

### Budget updates send every month

CloudHealth does not say whether an update merges the entries or replaces them. So a change to
`entries` reads the budget first, lays the given entries over the stored ones, and sends all of
them. The costs of that rule:

- an entry cannot be removed, and the cloud, the year and the split cannot be changed;
- a perspective group the budget does not have yet needs all 12 months;
- a budget with an entry that cannot be read, or over 900 entries, is refused;
- CloudHealth offers no version check, so a change someone else makes between the read and the write
  can be overwritten. Updates of one budget through the same running connector take turns.

A change without `entries` sends no amount at all. An update is reported done only when CloudHealth's
reply shows it; when a write's outcome is unknown, the error says to read it back before retrying.

In standalone mode the budget is recorded before an update or a delete. When that read fails, the
record says so and the write goes on, as for every connector. `useAmortization` is always sent on a create:
CloudHealth leaves a budget without it out of its Forecasting.

### Deletes are checked twice

CloudHealth deletes every kind of object through one GraphQL mutation. The connector takes only an
id of the form `crn:<customer>:budget/<uuid>`, and reads it back as a budget before it deletes it.

### Anomaly feedback has overlapping answers

CloudHealth's documentation gives `YES` as "the anomaly was expected", `NO` as "this was an
unexpected anomaly" and `EXPECTED` as "no, this was an expected anomaly". `YES` and `EXPECTED` read
alike; the connector sends the one it is given.

### Not covered

Changing perspectives and saved reports, commitment discounts, forecasts, efficiency targets (the
system target is used), the other rightsizing types, FlexReports, partner APIs, and reading another
organization than the key's default one.

### People are not shown

Who made a budget and who gave feedback on an anomaly are never asked for, a perspective's named
assets (IAM users among them) are left out of its groups, and a resource's tags are not read. Names
an organization gives its own perspective groups, cost dimension members or resources are shown, and
a perspective's rules are shown as they were written, whatever values they match on.

## Write scope

In standalone mode a write runs only on what `NIMBUS_MCP_CLOUDHEALTH_WRITE_SCOPE` names, comma
separated: `cloud:<AWS|AZURE|GCP>` for a budget create, `budget:<budgetId>` for an update or a
delete, and `tenant:<number>` for anomaly feedback, the customer number an anomaly's id starts with
(`crn:<number>:cost-anomaly/...`): anomalies are found daily, so no scope could name one beforehand.

## Not verified against a live account

Every reply shape is written from CloudHealth's published documentation (read 2026-12-22). In
particular: the shape of a GraphQL error; whether an update merges or replaces a budget's entries;
whether a dimension's members can overlap; and which fields the anomaly and rightsizing lists
sort by. `bun run test:sandbox` checks the reads with `CLOUDHEALTH_API_KEY` set, and the budget
writes when `CLOUDHEALTH_SANDBOX_CLOUD` names a cloud (`AWS`, `AZURE` or `GCP`) too. Anomaly
feedback has no live test, since it cannot be taken back.

## See also

- [Nimbus Connectors Overview](https://nimbus-agent.dev/user-guide/connectors/)
- [Nimbus Architecture Overview](https://nimbus-agent.dev/architecture-overview/)
- [HITL and Safety](https://nimbus-agent.dev/user-guide/hitl-and-safety/)

## License

AGPL-3.0
