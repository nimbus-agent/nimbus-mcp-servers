# Gcp Connector

## What this is

First-party Nimbus MCP connector for Google Cloud, driven through the `gcloud` CLI (and `kubectl` for
GKE). It lists the Cloud Run services of a project and region, reads one GKE deployment, and offers two
owner-approved write tools: deploying an image to Cloud Run and restarting a GKE deployment's rollout.
`gcp_gke_workload_get` is the before-state of the restart. Its [cost tools](#cost) read spend from
the Cloud Billing export to BigQuery, budgets and Recommender cost recommendations, and change
budgets and recommendation states, over Google's REST APIs rather than `gcloud`.

## Install

Bundled with Nimbus — no separate install required. The connector runs `gcloud`, and for the GKE tools
`kubectl` too; both must be installed and on `PATH`, and the GKE tools also need
`gke-gcloud-auth-plugin`.

## Quickstart

```bash
nimbus connector auth gcp --gcp-credentials-json <path> --gcp-project-id <id>
nimbus ask "Summarize my recent activity in Gcp"
```

The gateway injects credentials as environment variables at spawn time; the connector itself never
touches the vault. The child process gets the connector's whole environment, so `gcloud` signs in
however it does.

| Variable | Required | Purpose |
| --- | --- | --- |
| `GOOGLE_APPLICATION_CREDENTIALS` | no | A Google key file; re-set to its trimmed value when set and non-empty. `gcloud` does not sign in with it. The cost tools sign in with it; see [Signing in](#signing-in). |
| `NIMBUS_MCP_GCP_MAX_BYTES_BILLED` | no | The most bytes one `gcp_cost_list` query may bill, a whole number up to 1 TiB (1099511627776). Default ceiling: 100 GiB. |
| `NIMBUS_CONNECTOR_SCRATCH_DIR` | no | An absolute path under which the GKE tools make their private kubeconfig directory; a relative value is refused. Default: the system temp directory. |
| `NIMBUS_MCP_GCP_WRITE_SCOPE` | standalone writes only | The write allow-list; see [The writes](#the-writes). Unset means no write is authorised. |

The project is always the call's `projectId`; `GOOGLE_CLOUD_PROJECT` is not read by this connector.

Reads run `gcloud ... --format json`. A non-zero exit is reported as `gcloud exited <code>:` followed by
the first 500 characters of stderr. Every caller-supplied string is checked by the `cliArg` schema from
`shared/cli-json-kit.ts` before the CLI runs: it refuses an empty value, a leading `-` and control
characters. On Windows, where `gcloud` is a batch file, the spawn layer also refuses a value carrying
`cmd.exe` metacharacters.

Tools exposed:

| Tool | Purpose |
| --- | --- |
| `gcp_cloud_run_service_list` | List the Cloud Run services of a project and region (`projectId`, `region`; `gcloud run services list`). |
| `gcp_gke_workload_get` | One GKE deployment (`projectId`, `location`, `cluster`, `namespace`, `deployment`): `name`, `namespace`, `replicas`, `readyReplicas`, `generation`, `observedGeneration`, `restartedAt`, `images`. A `NotFound` from `kubectl` is `deployment not found`; a failure to fetch cluster credentials is reported as itself. |
| `gcp_cloud_run_deploy` (write) | Deploy `image` to the Cloud Run `service` in `projectId` and `region` (`gcloud run deploy --quiet`). Returns `{ok: true}`. |
| `gcp_gke_workload_restart` (write) | `kubectl rollout restart deployment <deployment> -n <namespace>` on the given GKE cluster (same five arguments as the get). Returns `{ok: true}`. |

The two GKE tools fetch cluster credentials with `gcloud container clusters get-credentials
--location=<location>` into a private, initially empty kubeconfig that is removed afterwards, so the
owner's `~/.kube/config` is neither read nor changed. `--location` replaces `--zone`, which makes a
regional cluster work.

### The writes

Both are registered through `createWriteToolRegistrar` (`shared/consent-kit.ts`) and declare
`recoverable: true`, so neither captures a pre-state. Standalone, each needs owner consent and a target
allowed by `NIMBUS_MCP_GCP_WRITE_SCOPE`, a comma-separated list of `kind:value` terms matched exactly (no
prefix match; an empty or unset scope allows nothing, and an unknown kind fails at startup). The kinds
are `project`, taken from the call's `projectId`, and the cost writes' `billing-account`, `budget` and
`recommendation` (see [The cost writes](#the-cost-writes)).

| Write | Changes | Scope term |
| --- | --- | --- |
| `gcp_cloud_run_deploy` | Deploys the image to the named service. | `project:<projectId>` |
| `gcp_gke_workload_restart` | Triggers a rolling restart of the deployment. | `project:<projectId>` |

## Cost

The cost tools call Google's REST APIs over HTTPS, not through `gcloud`: BigQuery
(`bigquery.googleapis.com`) for spend, the Billing Budget API (`billingbudgets.googleapis.com`) and
Recommender (`recommender.googleapis.com`). Every request is sent with redirects refused and a
30-second timeout (90 seconds for a query). A failed call is reported as
`Google <service> <METHOD> <path> <status>:` followed by at most 400 characters of the reply. A path
is built only from checked parts: a billing account id, a project id, a location, a cost recommender,
a full budget or cost recommendation name, or an export table.

### Signing in

The token is for the `cloud-platform` scope, and is taken from, in order:

1. **The key file `GOOGLE_APPLICATION_CREDENTIALS` names**, when it is set: a `service_account` key
   signs a token request with its private key, and an `authorized_user` file (what
   `gcloud auth application-default login` writes) uses its refresh token, both at
   `oauth2.googleapis.com`. Any other type is refused, and so is a file whose `token_uri` is another
   host or whose `universe_domain` is not `googleapis.com`. At most 64 KiB of the file is read. An
   error about the file names the variable, never the file's path or contents.
2. **`gcloud`**, when it is not set: `gcloud config config-helper --format=json`, which is whatever
   `gcloud auth login` signed in.

The token is kept until a minute before it expires, and dropped on a 401. `gcloud` itself ignores
`GOOGLE_APPLICATION_CREDENTIALS` for its own sign-in, so the Cloud Run and GKE tools are unaffected
by it.

The roles the identity needs:

| Tools | Role |
| --- | --- |
| `gcp_cost_list` | BigQuery Data Viewer on the export dataset, and BigQuery Job User in the project the query runs in |
| `gcp_budget_list`, `gcp_budget_get` | Billing Account Viewer (or Costs Manager) on the billing account |
| `gcp_budget_create`, `_update`, `_delete` | Billing Account Costs Manager (or Administrator) |
| `gcp_cost_recommendation_list`, `gcp_recommendation_get` | the recommender's viewer role, such as Compute Recommender Viewer, or Recommender Viewer |
| `gcp_recommendation_mark_*` | the recommender's admin role, such as Compute Recommender Admin |

### What a query costs

`gcp_cost_list` reads the [Cloud Billing export to
BigQuery](https://cloud.google.com/billing/docs/how-to/export-data-bigquery), which must already be
set up. Each call without a cursor runs one query, billed to `jobProjectId` (default: the table's
project) at BigQuery's on-demand price, $6.25 per TiB scanned. Every query carries
`maximumBytesBilled`: `maxBytesBilled` when given, else 10 GiB, and at most 100 GiB unless
`NIMBUS_MCP_GCP_MAX_BYTES_BILLED` sets another ceiling (up to 1 TiB). BigQuery refuses a query that
would scan more before it runs, and nothing is billed; the tool says so. The table's partitioning is
read first, with the free `tables.get`, so the query scans only the partitions of its window.

A query still running after 60 seconds returns `{items: [], pending: true, nextCursor}`; passing
the cursor back reads the finished job's results without running it again. A finished result of
more than 1000 rows pages the same way. A job's results expire after about a day.

### The cost tools

| Tool | Purpose |
| --- | --- |
| `gcp_cost_list` | Spend from the export table `exportTable` (`project.dataset.table`) from `sinceMs` to `untilMs` (default the last 30 days, at most 366), `granularity` `Daily` or `Monthly`, `basis` `net` (cost plus credits, the default) or `gross`, grouped by up to two of `service`, `sku`, `project`, `region`, `cost_type` or `label:<key>` (a label group is named `tag:<key>` in the rows). Cost kit rows, as `{items, nextCursor, skipped}`. |
| `gcp_budget_list` | The budgets of a `billingAccountId` (only those scoped to `projectId` when given), each in the cost kit's budget shape plus `displayName`. The API reports no spend, so `actualSpend` and `forecastedSpend` are always `null`. |
| `gcp_budget_get` | One `budget` by its full name, `billingAccounts/<account>/budgets/<id>`. The before-state of the update and the delete. |
| `gcp_cost_recommendation_list` | The cost recommendations of one `recommender` in one `location` under `parent` (`projects/<id>`, or `billingAccounts/<id>` for the spend-based commitment recommender only), `states` default `ACTIVE`. Zonal recommenders, such as the idle VM one, take a zone (`us-central1-a`). Cost kit recommendations whose `id` is the full name. |
| `gcp_recommendation_get` | One `recommendation` by its full name. The before-state of the four marks. |
| `gcp_budget_create` (write) | A budget on `billingAccountId`: `amount` with `currency` (the account's), or `lastPeriodAmount: true`; a `calendarPeriod` (`MONTH` default, `QUARTER`, `YEAR`) or a `customPeriod`; optional `projectNumbers` (Google takes project numbers here, not ids); 1-10 `thresholds`, each a `percent` (0-1000) of `CURRENT_SPEND` or `FORECASTED_SPEND`; up to 5 Cloud Monitoring `notificationChannels`. Returns `{ok, budget}` with the new name. |
| `gcp_budget_update` (write) | Change a budget's `displayName`, `amount`, `thresholds` (replacing all of them) or `notificationChannels` (`[]` removes them). Only the fields given are written, with the etag read, so a budget changed in between is refused, not overwritten. |
| `gcp_budget_delete` (write) | Delete a budget. |
| `gcp_recommendation_mark_claimed`, `_succeeded`, `_failed` (write) | Set a cost recommendation's state, from `ACTIVE`, `CLAIMED`, `SUCCEEDED` or `FAILED`, with optional `stateMetadata`. |
| `gcp_recommendation_mark_dismissed` (write) | Dismiss a cost recommendation, from `ACTIVE` only. |

A mark changes only the recommendation's state, never the resource, and Recommender has no way
back to `ACTIVE`. Each is read first, refused from a state it cannot leave, and sent with the etag
read.

### The cost writes

The seven writes are registered through `createWriteToolRegistrar`. The budget create and update
declare `recoverable: true`; the delete and the four marks `recoverable: false`. The update, the
delete and the marks record the object's state before they change it.

| Write | Scope term |
| --- | --- |
| `gcp_budget_create` | `billing-account:<id>`, for example `billing-account:01A2B3-C4D5E6-F7A8B9` |
| `gcp_budget_update`, `_delete` | `budget:<the budget's full name>` |
| `gcp_recommendation_mark_*` | `recommendation:<the recommendation's full name>`, as the list returns it: Recommender names the project by its number, `projects/123456789012/...` |

Standalone, a write with a fractional number in its arguments (an `amount` of `1500.25`, a
threshold of `87.5`) currently fails before anything is sent, in the consent layer's request
digest; a whole number works. Through the gateway it works.

### Shapes not verified against a live reply

- The key file's field names and the `authorized_user` refresh grant, and the
  `credential.access_token` and `token_expiry` fields of `gcloud config config-helper`.
- The billing account id form `XXXXXX-XXXXXX-XXXXXX` (hexadecimal, either case).
- An etag mismatch is read as "changed since it was read" on a 409 (`ABORTED`), a 412, or a 400
  whose status is `FAILED_PRECONDITION`. A budget or recommendation read back without an etag is
  not changed.
- The refusal of an over-cap query is recognised by the reason `bytesBilledLimitExceeded`, or a 400
  whose message says "bytes billed".
- The export table's partitioning is read from `tables.get`, never assumed.
- At most 10 threshold rules per budget.
- A recommendation's saving is the negated `primaryImpact.costProjection.cost` over its `duration`;
  only 30 days (a month) and 365 days (a year) are mapped, any other duration leaves it `null`.
- Which location each recommender lists in (global, a region or a zone).
- A custom period's `endDate` is inclusive.

## See also

- [Nimbus Connectors Overview](https://nimbus-agent.dev/user-guide/connectors/)
- [Nimbus Architecture Overview](https://nimbus-agent.dev/architecture-overview/)
- [HITL and Safety](https://nimbus-agent.dev/user-guide/hitl-and-safety/)

## License

AGPL-3.0
