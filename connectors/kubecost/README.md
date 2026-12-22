# Kubecost Connector

## What this is

First-party Nimbus MCP connector for [Kubecost](https://www.kubecost.com), the Kubernetes cost-allocation service. It
reads cost allocation (`GET /model/allocation`), budgets and alerts, and creates, changes and
deletes budgets. Each write goes through the consent kit: in standalone mode every write is asked
for, checked against the write scope below, and recorded; in the gateway it is a write action that
needs approval (`hitlRequired` is `["write", "delete"]`).

No host is named in the manifest: Kubecost runs in the owner's own cluster, so the gateway adds the
one host of `KUBECOST_URL` to the sandbox when it starts the connector.

This connector and `opencost` share one allocation reader (`shared/k8s-allocation.ts`), because
OpenCost is the open-source core of Kubecost and both serve the same Allocation reply. The budget
and alert tools are Kubecost's own; OpenCost has neither.

## Install

Bundled with Nimbus. No separate install is required.

## Quickstart

```bash
nimbus vault set kubecost.url http://kubecost.example.svc:9090
# Optional, for an ingress that wants a bearer token; the URL must then be https
nimbus vault set kubecost.url https://kubecost.example.com
nimbus vault set kubecost.token <token>
```

The gateway injects the Vault keys as environment variables at spawn time; the connector itself
never touches the Vault. (The Vault keys are registered on the gateway side by the Nimbus release
that adds the Kubecost syncable; this README lists the variables the connector reads.)

Reach the service from where the gateway runs, for example `kubectl -n <ns> port-forward svc/<name> 9090`
and `http://127.0.0.1:9090`, or an ingress. Nimbus never starts a port-forward.

## Environment

| Variable | Required | Purpose |
| --- | --- | --- |
| `KUBECOST_URL` | yes | Base URL of the service, `http` or `https`, with no credentials, query or fragment. A path prefix is kept. |
| `KUBECOST_TOKEN` | no | Sent as `Authorization: Bearer <token>` when set. With a token the URL must be `https` (or `http` on `localhost`, `127.0.0.1` or `[::1]`); an `http` URL on any other host with a token is refused before any request, so the token never travels in clear text. |
| `NIMBUS_MCP_KUBECOST_WRITE_SCOPE` | for writes, standalone | The write scope: `instance:<host>` for a budget create, `budget:<budgetId>` for an update or delete (see below). |

Kubecost's service is usually unauthenticated inside the cluster. Whoever can reach `KUBECOST_URL`
can change its budgets, with or without this connector; the consent gate governs what the model may
do through it, not who else can reach the service.

## Tools

| Tool | Kind | Purpose |
| --- | --- | --- |
| `kubecost_allocation_list` | read | `GET /model/allocation` with `accumulate=false`. Inputs: `sinceMs`, `untilMs` (epoch ms; the start is moved back to UTC midnight; `untilMs` defaults to now, `sinceMs` to 7 days before it; at most 62 days), `aggregate` (`namespace` by default; `cluster`, `node`, `controllerKind`, `controller`, `service`, `pod`, `container`, `label:<name>`, `annotation:<name>`), `includeIdle` (sent as `idle`, default false), `cursor`, `limit` (page size, default 5000, at most 20000). Returns `{ items, nextCursor, skipped }`: rows are ordered by date then key, `nextCursor` (it carries the window, so every page of one listing reads the same window) goes back as `cursor`, and each page asks the service again. A reply without a `data` array is an error, never an empty page. |
| `kubecost_budget_list` | read | `GET /model/budgets`. Kubecost returns every budget at once; the tool pages them (`limit` 1 to 1000, default 200; `cursor` is the previous `nextCursor`). Returns `{ items, nextCursor, skipped }`. |
| `kubecost_budget_get` | read | One budget by `budgetId`, read from the same list (Kubecost has no single-budget read). |
| `kubecost_alert_list` | read | `GET /model/alerts/configs`: the configured alerts and whether global recipients are set. |
| `kubecost_alert_status_list` | read | `GET /model/alerts/status`: each scheduled alert's last and next run and its last error. |
| `kubecost_budget_create` | write | `POST /model/budget`. Inputs: `name`, `budgetType` (`allocations`, `asset`, `cloud`, `collections`), `values` (1 to 20 workload categories, each with 1 to 50 names, e.g. `{ namespace: ["payments"] }`), `interval` (`weekly` or `monthly`), `intervalDay` (weekly 0 = Sunday to 6; monthly 1 to 31, required), `spendLimit` (a whole number). |
| `kubecost_budget_update` | write | Reads the budget, then `POST /model/budget` with its `id` and the whole budget, the given fields replaced: `name`, `values`, `interval` (with `intervalDay`), `intervalDay`, `spendLimit`. |
| `kubecost_budget_delete` | write | Reads the budget (an unknown id is refused, not reported deleted), then `DELETE /model/budget?id=<budgetId>`. |

### Allocation rows

Each allocation item is the shared cost row (`shared/cost-kit.ts`), one allocation for one UTC day:
`date`; `amount` (the allocation's `totalCost`); `currency` (always `null`: the API does not report
it, and costs are in the currency the cluster's pricing is configured for); `groups`
(`[{ name: <aggregate>, value: <key> }]`); `breakdown` (the finite ones of `cpuCost`, `ramCost`,
`gpuCost`, `pvCost`, `networkCost`, `loadBalancerCost`, `sharedCost`, `externalCost`); `usage`
(`minutes`); and `attributes` (cluster, namespace, controller, controllerKind, node, pod, container
when present, the allocation's `start` and `end`, and its `name` when it differs from the key).
`skipped` counts allocations whose day or `totalCost` could not be read; such a row is never returned
as a zero, and a component cost that is not a finite number is left out of `breakdown`.

### Budgets

Each budget is the shared budget (`shared/cost-kit.ts`) plus Kubecost's own fields:

| Field | From |
| --- | --- |
| `name`, `id` | as Kubecost holds them; a budget without either is counted in `skipped` |
| `type` | `budgetType`, else the older `type` |
| `period` | `interval` (`weekly` or `monthly`) |
| `limit` | `spendLimit`; unreadable is `null`, never 0 |
| `actualSpend` | `currentSpend`, the current window's spend |
| `startDate`, `endDate` | the UTC days of the current `window` |
| `unit`, `currency`, `forecastedSpend` | always `null` |
| `values`, `intervalDay`, `kind` | as Kubecost holds them |
| `actions` | each `{ percentage, emailCount, slackWebhookCount, msTeamsWebhookCount, lastFired }` |

### Recipients are never shown

A budget action and an alert name their recipients: email addresses, Slack and Microsoft Teams
webhook URLs. A webhook URL is a credential and an address is a person, so this connector counts
them or says whether one is set, and never returns one: not in a tool's answer, not in what the
audit log records before a write, not in an error. Every error, an alert's `filter` and its
`lastError` have each URL replaced by `<url>` and each email address by `<email>`.

The writes never set `actions` (owner ruling, 2026-12-22). An update sends the budget's existing
actions back exactly as Kubecost holds them, so its alerts keep working. Add or change recipients
in the Kubecost UI.

### Alerts are read only

Kubecost documents no alert write API: alerts are set in the Kubecost UI or in Helm values, and Helm
overwrites UI-made alerts whenever the pod restarts (owner ruling, 2026-12-22). Each configured
alert is `{ id, type, window, aggregation, filter, threshold, efficiencyThreshold, spendThreshold,
baselineWindow, relativeThreshold, costMetric, emailCount, slackWebhookSet, msTeamsWebhookSet }`.
Each status entry is `{ type, window, aggregation, filter, scheduledOn, lastRun, nextRun,
lastError }`, `lastError` cut at 500 characters.

## Write scope (standalone)

`NIMBUS_MCP_KUBECOST_WRITE_SCOPE` is a comma-separated list of terms:

- `instance:<host>` allows a budget create on the Kubecost `KUBECOST_URL` names: its host, lower
  case, with the port unless it is the scheme's default (`https://kc.example.com:443` is
  `instance:kc.example.com`; `http://kubecost.svc:9090` is `instance:kubecost.svc:9090`).
- `budget:<budgetId>` allows an update or delete of that budget.

A write outside the scope is refused before any request.

## Verified against

Documentation only: Kubecost's allocation API page, and IBM's Kubecost Self Hosted 2.x Budget API
and alerts pages. No live instance was available, so the following are UNVERIFIED against a running
Kubecost, and the live sandbox test logs what a running one answers:

- The budget type field. IBM's current 2.x docs name it `budgetType`, the older docs `type`; a
  create sends both, since a Go decoder ignores the one it does not know.
- The delete path. IBM's current docs use `DELETE /model/budget?id=<id>`; the older docs
  `DELETE /model/deleteBudget`. A wrong route answers 404 or 405, an error, never a false success.
- Whether Kubecost answers a delete of an unknown id with an error. The connector reads the budget
  first and refuses an unknown id itself.
- What a create or update answers: the docs show `{ code, data: [budget...] }`. The tool returns
  `budget: null` when it cannot find the budget in the reply; the write was still made.
- The alert status nesting: an entry's alert fields are read from its `alert` object when it has
  one, else from the entry itself.
- Whether `/model/budgets` returns recipients in full. An update writes the actions back as read, so
  a masked webhook URL written back would replace the real one and stop the alert. An update is
  refused when any recipient reads back as other than a plain email or `http(s)` URL (a `*`, an
  empty string, a non-string), and the live read test logs, as booleans only, whether each one is
  well formed.
- Whether `/model/budgets` answers `data: null` when there are no budgets; it is read as an empty
  list.

Stated bounds: the first and last allocation day are partial when the window does not begin or end
at UTC midnight; the currency is whatever the cluster's pricing is configured for and is not
reported; whether the service returns exactly one allocation set per day for a window given as Unix
seconds is taken from the documentation.

## Live sandbox test

`bun run test:sandbox` runs the live tests when their variables are set:

- `KUBECOST_URL` (and `KUBECOST_TOKEN`, if the service wants one): the reads, logging the keys (never
  the values) of the raw budget, alert config and status replies.
- `KUBECOST_SANDBOX_NAMESPACE` as well: creates one throwaway budget on that namespace with a limit
  of 1 and no actions, changes its limit, and deletes it, logging whether the create's reply named
  the budget and whether it is gone after the delete. The scope is set by the test.
