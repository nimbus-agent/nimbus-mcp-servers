# Azure Connector

## What this is

First-party Nimbus MCP connector for Azure. It works over the ARM REST API
(`https://management.azure.com`). It lists the App Services of a resource group, reads one AKS node
pool, and offers two owner-approved write tools: restarting an App Service and scaling an AKS node
pool. `azure_aks_node_pool_get` is the before-state of the scale.

It also reads cost: spend from Cost Management,
budgets, and Advisor's cost recommendations, in the shared cost kit's shapes. It also offers six
owner-approved cost writes: creating, changing and deleting a budget, and postponing, dismissing and
reactivating an Advisor recommendation. See [Cost](#cost).

## Install

Bundled with Nimbus — no separate install required. The `az` CLI is needed only when no service
principal is set, outside the gateway: it then gives the token of your `az login`. With `az` missing
in that case, the tools fail with the spawn error.

## Quickstart

```bash
nimbus connector auth azure --azure-tenant-id <id> --azure-client-id <id> --azure-client-secret <secret>
nimbus ask "Summarize my recent activity in Azure"
```

The gateway injects credentials as environment variables at spawn time; the connector itself never
touches the vault.

## Signing in

Every tool signs in the same way, and one token serves them all. The token is for
`https://management.azure.com/`, and is taken from, in order:

1. **A service principal from the environment**, when `AZURE_TENANT_ID`, `AZURE_CLIENT_ID` and
   `AZURE_CLIENT_SECRET` are all set: the client-credentials grant at
   `login.microsoftonline.com`. The secret travels only in that request's body. When only some of the
   three are set, every tool fails with an error naming the missing ones; it does not fall back to
   `az`.
2. **`az login`**, when none of them is set: `az account get-access-token`.

The token is kept until a minute before it expires, and dropped on a 401.

| Variable | Required | Purpose |
| --- | --- | --- |
| `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET` | all three, or none | The service principal the tools sign in as; with none set, they use `az login`. |
| `NIMBUS_MCP_AZURE_WRITE_SCOPE` | standalone writes only | The write allow-list; see [The writes](#the-writes). Unset means no write is authorised. |

The roles the identity needs, at the scope it reads or writes:

| Tools | Role |
| --- | --- |
| `azure_app_service_list`, `azure_aks_node_pool_get` | Reader |
| `azure_app_service_restart` | Website Contributor (or Contributor) |
| `azure_aks_node_pool_scale` | Azure Kubernetes Service Contributor Role (or Contributor) |
| `azure_cost_list`, `azure_budget_list`, `azure_budget_get` | Cost Management Reader (or Reader) |
| `azure_budget_create`, `azure_budget_update`, `azure_budget_delete` | Cost Management Contributor (or Contributor) |
| `azure_advisor_cost_recommendation_list`, `azure_advisor_recommendation_get` | Reader |
| `azure_advisor_recommendation_postpone`, `_dismiss`, `_reactivate` | Advisor Contributor (or Contributor) |

An app with the Reader role only can use every read. A write then fails with Azure's 403, after it was
approved.

## App Service and AKS

A failed call is reported as `Azure <METHOD> <path> <status>:` followed by at most 400 characters of
the reply. Before any request, `subscriptionId` must be a GUID, and every other name must be one path
segment of letters, digits and `. _ ( ) : ~ -`. The results keep the shape the `az` commands returned:
the fields of ARM's `properties` sit at the top level.

Tools exposed:

| Tool | Purpose |
| --- | --- |
| `azure_app_service_list` | List the web apps of a resource group (`subscriptionId`, `resourceGroup`), as a JSON array. Function Apps and sites with no `kind` are left out, and `serverFarmId` is named `appServicePlanId`. At most 10 pages are read; when Azure has more, a second text block says the list is cut. |
| `azure_aks_node_pool_get` | One AKS node pool (`subscriptionId`, `resourceGroup`, `clusterName`, `poolName`), reduced to those of `count`, `vmSize`, `mode`, `powerState` (its `code`, as a string), `provisioningState`, `orchestratorVersion`, `enableAutoScaling`, `minCount`, `maxCount` that the reply holds. A reply with none of them is `node pool not found`. |
| `azure_app_service_restart` (write) | Restart an App Service (`subscriptionId`, `resourceGroup`, `name`). Returns `{ok: true}`. |
| `azure_aks_node_pool_scale` (write) | Scale a node pool to `nodeCount` (integer, 0 or more) for the same four identifiers as the get. The pool is read, then written back with only the count changed. It does not wait for the scaling to end: it returns `{ok: true, accepted: true, provisioningState}` as soon as Azure accepts. Read the pool again to see the outcome. When Azure gives the pool's `eTag`, a pool that changed between the read and the write is refused; without one, the write is not guarded against that. A pool with autoscaling on is refused. |

The API versions are `2025-05-01` (`Microsoft.Web`) and `2026-10-01` (`Microsoft.ContainerService`).

### The writes

Both are registered through `createWriteToolRegistrar` (`shared/consent-kit.ts`) and declare
`recoverable: true`, so neither captures a pre-state. Standalone, each needs owner consent and a target
allowed by `NIMBUS_MCP_AZURE_WRITE_SCOPE`, a comma-separated list of `kind:value` terms matched exactly
(no prefix match; an empty or unset scope allows nothing, and an unknown kind fails at startup). The only
kind is `resource_group`, taken from the call's `resourceGroup`.

| Write | Changes | Scope term |
| --- | --- | --- |
| `azure_app_service_restart` | Restarts the named App Service. | `resource_group:<resourceGroup>` |
| `azure_aks_node_pool_scale` | Sets the node pool's node count. | `resource_group:<resourceGroup>` |

## Cost

The cost tools sign in as above. Every request is sent with redirects refused
and a 30-second timeout (120 seconds for a cost query). A failed call is reported as
`Azure <METHOD> <path> <status>:` followed by at most 400 characters of the reply. A path is built
only from checked parts: an ARM scope of a documented form, a subscription GUID, a budget name, or
a recommendation's ARM id.

### Quota

Cost Management meters queries: 12 query units per 10 seconds and 600 per hour. A
throttled call (429) is reported as "Azure is throttling these requests (429): try again in N
seconds", with N from the reply's headers when it gives one. Ask for a long window once and page
with `nextCursor` rather than repeating short queries.

### The cost tools

| Tool | Purpose |
| --- | --- |
| `azure_cost_list` | Spend at an ARM `scope` (a subscription, resource group, billing account or management group) from `sinceMs` to `untilMs` (default the last 30 days, at most 365), `type` `ActualCost` or `AmortizedCost`, `granularity` `Daily` or `Monthly`, grouped by up to two `groupBy` dimensions or tags (a tag group is named `tag:<key>`). Cost kit rows, as `{items, nextCursor, skipped}`. |
| `azure_budget_list` | The budgets at a `scope`, each `{name, type, period, limit, unit, currency, actualSpend, forecastedSpend, startDate, endDate}`. |
| `azure_budget_get` | One budget by `scope` and `name`, in the same shape. The before-state of the update and the delete. |
| `azure_advisor_cost_recommendation_list` | Advisor's cost recommendations for a `subscriptionId` (`top` 1-100 per page, default 50), as cost kit recommendations whose `id` is the recommendation's ARM id. |
| `azure_advisor_recommendation_get` | One recommendation by its ARM `id`. The before-state of the three Advisor writes. |
| `azure_budget_create` (write) | A Cost budget: `amount` per `timeGrain` (`Monthly`, `Quarterly`, `Annually`) from `startDate` (the first of a month, not before 2017-06-01) to an optional `endDate`, with 1-5 `alerts`, each a `threshold` percentage of `Actual` or `Forecasted` spend sent to emails or action groups (action groups only at a subscription or resource group scope). A name already taken at that scope is refused. |
| `azure_budget_update` (write) | Change a budget's `amount`, `timeGrain`, `endDate` or `alerts` (the alerts given replace all of them). The budget is read and written back with its eTag, so a budget changed by someone else in between is refused, not overwritten. |
| `azure_budget_delete` (write) | Delete a budget and its alerts. |
| `azure_advisor_recommendation_postpone` (write) | Hide a recommendation for 1-90 `days`. |
| `azure_advisor_recommendation_dismiss` (write) | Hide a recommendation until it is reactivated. |
| `azure_advisor_recommendation_reactivate` (write) | Delete every postpone or dismissal of a recommendation that the subscription lists (at most 10 pages of them), returning `{ok, reactivated, failed}`: `ok` is false when any delete failed, with `partial: true` when others succeeded. |

The six writes are registered through `createWriteToolRegistrar`. The budget delete declares
`recoverable: false` (its alert history is gone), and the others `recoverable: true`. The update,
the delete and the three Advisor writes record the object's state before they change it.

| Write | Scope term |
| --- | --- |
| `azure_budget_create`, `_update`, `_delete` | `budget:<scope>/<name>`, for example `budget:/subscriptions/<id>/team` |
| `azure_advisor_recommendation_postpone`, `_dismiss`, `_reactivate` | `advisor-recommendation:<the recommendation's ARM id>` |

### Shapes not verified against a live reply

- **The saving of a recommendation** is read from `extendedProperties.savingsAmount` (a monthly
  figure) and `savingsCurrency`. The Advisor reference does not list these fields; a value that is
  not a number or a currency code is `null`.
- **A tag grouping's column** in a Cost Management reply is read either from a column named by the
  tag key or from a `Tag` column holding `key:value`, since the reference does not say which.

## See also

- [Nimbus Connectors Overview](https://nimbus-agent.dev/user-guide/connectors/)
- [Nimbus Architecture Overview](https://nimbus-agent.dev/architecture-overview/)
- [HITL and Safety](https://nimbus-agent.dev/user-guide/hitl-and-safety/)

## License

AGPL-3.0
