# CloudZero Connector

## What this is

First-party Nimbus MCP connector for [CloudZero](https://www.cloudzero.com), the cloud cost
platform, over the CloudZero API v2 at `https://api.cloudzero.com`. It reads cost, dimensions,
views, budgets, insights and Optimize recommendations, and creates, changes and deletes budgets and
sets the status of insights and recommendations. Each write goes through the consent kit: in
standalone mode every write is asked for, checked against the write scope below, and recorded; in
the gateway it is a write action that needs approval (`hitlRequired` is `["write", "delete"]`).

Cost comes back as the shared cost row, recommendations as the shared recommendation and budgets as
the shared budget (`shared/cost-kit.ts`), each with CloudZero's own fields beside them.

## Install

Bundled with Nimbus. No separate install is required. Standalone:
`npx @nimbus-dev/connectors cloudzero`.

## Quickstart

```bash
export CLOUDZERO_API_KEY=<api key>
# Optional: run the requests that support it in CloudZero's test mode
export CLOUDZERO_TEST_KEY=<any string>
```

In the gateway, the key is held in the Vault and injected as an environment variable at spawn time;
the connector itself never touches the Vault.

## Environment

| Variable | Required | Purpose |
| --- | --- | --- |
| `CLOUDZERO_API_KEY` | yes | A CloudZero API key, sent as the raw `Authorization` header (CloudZero's keys are not bearer tokens, so there is no `Bearer` prefix). Give it only the scopes of the tools you use (below). |
| `CLOUDZERO_TEST_KEY` | no | Turns on CloudZero's test mode (see below). |
| `NIMBUS_MCP_CLOUDZERO_WRITE_SCOPE` | for writes, standalone | The write scope (see below). |

## Tools

| Tool | Kind | Key scope | Purpose |
| --- | --- | --- | --- |
| `cloudzero_cost_list` | read | `billing:read_costs` | `GET /v2/billing/costs`, daily, as cost rows. One page per call (see below). Inputs: `sinceMs`, `untilMs` (epoch ms; the start is moved back to UTC midnight; the end defaults to the next UTC midnight, the start to 7 days before the end; at most 366 days), `groupBy` (up to 4 dimension ids), `filters` (dimension id to values; a leading `!` on the id leaves those values out), `costType` (default `real_cost`), `cursor`. |
| `cloudzero_dimension_list` | read | `billing:read_dimensions` | `GET /v2/billing/dimensions`: the ids `groupBy` and `filters` take (`Service`, `Tag:Name`, …). |
| `cloudzero_view_list` | read | `views:read_views` | `GET /v2/views`, paged. |
| `cloudzero_view_get` | read | `views:read_view` | One view by `viewId`. |
| `cloudzero_budget_list` | read | `budgets:read_budgets` | `GET /v2/budgets?expand=current`, paged: each budget's months, alerts, and this month's planned and actual spend. |
| `cloudzero_budget_get` | read | `budgets:read_budget` | One budget by `budgetId`. |
| `cloudzero_insight_list` | read | `insights:read_insights` | `GET /v2/insights`, paged, by `status` and `effort`. |
| `cloudzero_insight_get` | read | `insights:read_insight` | One insight by `insightId`. |
| `cloudzero_recommendation_list` | read | `optimize:list_recommendations` | `GET /v2/optimize/recommendations`, largest cost impact first, by `status`; `limit` 1 to 1000, default 100, always sent (CloudZero's own default is 60000). CloudZero leaves out recommendations worth under $1 over 30 days. |
| `cloudzero_recommendation_get` | read | `optimize:get_recommendation` | One recommendation by `recommendationId`. |
| `cloudzero_budget_create` | write | `budgets:create_budget` | `POST /v2/budgets` on a view: `name` (unique within the view), `monthlyLimits` (1 to 60 of `{ month: "YYYY-MM", amount }`, whole currency units), `alerts` (up to 20 of `{ percent, enabled }`). Recoverable: a delete undoes it. |
| `cloudzero_budget_update` | write | `budgets:read_budget`, `budgets:update_budget` | Reads the budget, then `PATCH /v2/budgets/{budgetId}`: `name`, `viewId`, `monthlyLimits`, `alerts` (see "Updates lay months over the stored ones"). Not recoverable; the budget is recorded before the write. |
| `cloudzero_budget_delete` | write | `budgets:read_budget`, `budgets:delete_budget` | Reads the budget (an unknown id is refused), then `DELETE /v2/budgets/{budgetId}`. CloudZero cannot restore a deleted budget; it is recorded before the write. |
| `cloudzero_insight_update` | write | `insights:read_insight`, `insights:update_insight` | Reads the insight, then `PATCH /v2/insights/{insightId}` with its `status` alone: new, in_progress, on_hold, addressed or ignored. |
| `cloudzero_recommendation_update` | write | `optimize:get_recommendation`, `optimize:update_recommendations` | Reads the recommendation, then CloudZero's bulk `PATCH /v2/optimize/recommendations` naming this one id, with its `status` (not_started, in_progress, addressed, ignored) and an optional `reason` for CloudZero's activity log. The reply must name exactly this id, or the tool says the change was sent and should be read back. |

Every write sends a fresh `cloudzero-idempotency-key`, and an error whose reply does not confirm the
write says the change was sent, so a retry is not taken for a first attempt.

### Cost: 60 calls a day

CloudZero allows **60 calls a day** to `/v2/billing/costs`, shared with its AI-signals costs; a page
fetched with a cursor does not count. `cloudzero_cost_list` asks for one page per call and never
pages on its own. Its `nextCursor` goes back as `cursor` with the same other arguments, within 24
hours (CloudZero then answers 410). The default end is the next UTC midnight, so a call minutes
later asks for the same window and a cursor still fits. Amounts are in the organization's billing
currency, which CloudZero does not name, so `currency` is always null. A `Tag:<key>` dimension is
named `tag:<key>` in a row's `groups`, the cost kit's tag convention.

### Recipients are never shown

A view names who receives its alerts (email addresses, Slack channels) and which users made and own
it. None of that is returned: a view is built from an allow-list of fields, and its recipients
appear only as counts (`alertRecipients`). A view's `filter` is returned as CloudZero holds it, and
a tag filter can hold any value, an email-valued tag included; it is cost data, not a recipient
list. Budget alerts reach the view's recipients, so the create and update descriptions say so.

### Updates lay months over the stored ones

CloudZero does not say whether a budget `PATCH` merges `planned_limits` and `alerts` or replaces
them. The update reads the budget and sends each map whole: the stored one, every key and amount as
CloudZero wrote it, with the given months and percents laid over it. So the result is the same
either way. The costs of that rule:

- an update never removes a month and cannot zero one (amounts are at least 1);
- an alert is stopped by `enabled: false`, never removed;
- CloudZero offers no version check, so a change someone else makes between the read and the write
  is overwritten;
- the 60-month cap is on what is given; the body may carry more.

Amounts are whole currency units: the consent kit's audit record cannot hold a fractional number.

### Test mode

With `CLOUDZERO_TEST_KEY` set, the requests to views, budgets and insights carry it as
`cloudzero-test-key`, and CloudZero runs them on isolated test data kept about an hour. **Reads
too**: in test mode views, budgets and insights show only what writes with the same key made, so
they read empty and a live id is not found. Their answers carry `testMode: true`. Cost, dimensions
and recommendations document no test mode and still show live data.
`cloudzero_recommendation_update` is refused while the key is set, since it would change a live
recommendation.

## Write scope (standalone)

`NIMBUS_MCP_CLOUDZERO_WRITE_SCOPE` is a comma-separated list of terms:

- `view:<viewId>` allows a budget create on that view, and an update that moves a budget to it;
- `budget:<budgetId>` allows an update or delete of that budget (an update that moves it to another
  view needs that `view:` term too);
- `insight:<insightId>` allows a status change of that insight;
- `recommendation:<recommendationId>` allows a status change of that recommendation.

A write outside the scope is refused before any request.

## Verified against

Documentation only: CloudZero's API v2 reference (the OpenAPI embedded in each page at
docs.cloudzero.com/reference, read 2026-12-22). No account was available, so the following are
UNVERIFIED against a live one:

- Every reply shape. A 200 without the expected key is an error naming the endpoint, never an
  empty page.
- Whether a budget `PATCH` merges or replaces its maps (the update is built to mean the same either
  way).
- What the Optimize endpoints answer for an unknown recommendation: they document only 200 and 422,
  so a 404 or a 422 on a recommendation read is taken as "no such recommendation".
- Whether a live view is visible to a test-mode budget create (the live sandbox test logs it).
- What the bulk recommendation update answers when one id is unknown.

From 2027-01-01 CloudZero reports anomalies as incidents (`/v2/incidents`), not insights; this
connector does not read incidents yet.

## Live sandbox test

`bun run test:sandbox` runs the live tests when their variables are set:

- `CLOUDZERO_API_KEY`: the reads, with the test key unset, including one cost call (of the 60 a
  day).
- `CLOUDZERO_TEST_KEY` and `CLOUDZERO_SANDBOX_VIEW_ID` as well: in test mode, creates one throwaway
  budget on that view for a month in 2099, adds a month, reads the union back, and deletes it. If
  CloudZero refuses the create with a 400 or 404 (a live view not visible in test mode), the test
  logs that and ends there. The scope is set by the test.

## License

AGPL-3.0-only. See the repository's `LICENSE` and `NOTICE`.
