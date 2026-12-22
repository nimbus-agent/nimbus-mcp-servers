# Cost step 9: Datadog Cloud Cost Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add Datadog Cloud Cost to the existing `datadog` connector: cost, metric, tag-key, anomaly, recommendation and budget reads, and budget create / update / delete behind the consent kit.

**Architecture:** The two existing tools stay as they are. New tools live in `src/tools/`, one module per resource, over one client in `src/client.ts`; one mapper module per object. Cost is read through Datadog's timeseries query with the `cloud_cost` data source, from a query string the connector builds out of checked parts.

**Tech Stack:** Bun, TypeScript strict, zod 4, `shared/env-json-api.ts`, `shared/cost-kit.ts`, `shared/consent-kit.ts`. No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-20-cost-connectors-design.md` (step 9). Reviewed by Antigravity on 2026-12-22; each finding was checked against the code or Datadog's docs before it was taken. API facts: Datadog's published OpenAPI (`DataDog/datadog-api-client-typescript`, `.generator/schemas/v2/openapi.yaml`) and docs pages, read 2026-12-22. Every reply shape is UNVERIFIED against a live account.

## Docs check (2026-12-22)

| What | Request | Facts that shape the code |
| --- | --- | --- |
| Cost | POST `/api/v2/query/timeseries` | Body `{data: {type: "timeseries_request", attributes: {from, to, queries: [{data_source: "cloud_cost", name, query}], formulas}}}`, ms. Reply `data.attributes` `{series: [{group_tags: ["k:v"], query_index, unit}], times, values}`, plus a top-level `errors` string on a 200. `times` is described as seconds and exampled in ms. A formula `limit` has no effect on a timeseries. No window or group limit is documented; data is kept 15 months (Cloud Cost docs) |
| Metrics, currency | GET `/api/v2/cost/tag_metadata/metrics`, `/currency` | `filter[month]` (`YYYY-MM`) required, `filter[provider]` optional. Currency is the *dominant* one, at most one entry. Preview |
| Tag keys | GET `/api/v2/cost/tag_keys` | `filter[metric]` optional |
| Anomalies | GET `/api/v2/cost/anomalies`, `/{id}` | `start`, `end` ms (default: latest stable 7 days), `dismissal_cause`, `provider_ids` repeated, `limit` (200), `offset`; reply `data.attributes` `{anomalies, total_count, ...}`. `dismissal.updated_by` can be an email address. What an omitted `dismissal_cause` returns is not stated. Preview |
| Recommendations | POST `/api/v2/cost/recommendations` (a read) | `page[size]` 1-5000, `page[token]`; body `{data: {type: "recommendations_filter", attributes: {view, filter, sort}}}`, `type` required; `meta.page.next_page_token`. Savings are **daily**, with an ISO currency. Preview |
| Budgets | GET `/api/v2/cost/budgets`, `/budget/{id}`; PUT `/budget`; POST `/budget/validate`; DELETE `/budget/{id}` | Monthly; months are integers `YYYYMM`. PUT without an id **creates**, with an id updates; merge or replace of `entries` is not stated. GET takes `actual`, `forecast` and `start` + `end` (both or neither). DELETE answers 204 and also deletes the budget's custom forecast (budgets docs page). `attributes.id` wins over `data.id` when both are sent. Validate answers `data.attributes` `{valid, errors}`; its request schema has no `tags` |

Not writable by API, so not built: recommendation status, anomaly dismissal. Left out of scope: custom forecasts, budget alerts (they are Datadog monitors), cost account configuration.

Permissions: `timeseries_query` and `cloud_cost_management_read` for reads; `ccm_budget_write` for budget writes (the permissions docs page; the OpenAPI names none for budgets).

## Global Constraints

- Every CLAUDE.md non-negotiable. Each write goes through `createWriteToolRegistrar`, checked by hand per tool; the registrar is passed on inside an object (`scripts/write-registration-shape.test.ts`).
- Auth, base and error label stay as today: `DD_API_KEY` + `DD_APP_KEY`, `https://api.<DD_SITE>`, `Datadog`. The refusal text `DD_API_KEY and DD_APP_KEY must be set` is unchanged, and so are `datadog_monitor_list` and `datadog_incident_list`.
- The model never supplies a raw metrics query. It supplies `metric`, `groupBy` and `filters`, and only `src/query.ts` turns them into a string:
  - `METRIC = /^[A-Za-z][A-Za-z0-9_.]{0,199}$/`; `TAG_KEY = /^[A-Za-z][A-Za-z0-9_.\/-]{0,199}$/`.
  - A filter value is 1-200 characters with no control character, `"`, `\` or `*` (a wildcard to Datadog). A leading `!` on a filter key negates it.
  - `groupBy` holds no key twice.
- Model-chosen ids match `/^[A-Za-z0-9_-]{1,128}$/` and are `encodeURIComponent`-encoded. Query strings are built once with `URLSearchParams`.
- Never returned: `created_by`, `updated_by`, `org_id`, `dismissal.updated_by`. Every object is mapped by allow-list.
- A 200 without the expected key is an error naming the endpoint, never an empty list, and never quotes the body. A 404 on a get becomes `no Datadog <object> <id>`.
- An unreadable number is `null` or a skipped row, never 0. A `null` point in a cost series is no data: left out and not counted.
- `CostRow.currency` is `null`: the reply names a unit ("dollar"), not an ISO code. The unit's name goes in `attributes.unit`, and the amount is not rescaled.
- `mutates` prefix `datadog`; write scope variable `NIMBUS_MCP_DATADOG_WRITE_SCOPE`; kinds `site`, `budget`.
- `sync:tool-names` and its audit silently skip a one-line name list, and `DATADOG_TOOL_NAMES` is one today. Task 1 rewrites it by hand, once, in the multi-line form with a trailing comma after every name; after that only `bun run sync:tool-names` changes it.
- Run test files in parallel groups in one call, not one after another.

## Review Focus

1. **A total that is silently short.** Datadog returns every group, so the connector cuts the list itself: the answer says how many groups were left out and what they add up to. (Task 2.)
2. **Buckets that are not days.** Datadog may use a larger interval than asked for. The request asks for a one-day interval, and times that are not strictly increasing UTC midnights with a smallest gap of one day are an error, not mislabelled daily rows. A single point for a window of several days is refused too, since its length cannot be known. (Task 2.)
3. **An update that creates.** PUT is also the create call. An update of an unknown id makes only the GET; a sent update always carries `data.id`, and a reply naming another id is an error. (Task 5.)
4. **An update that drops entries.** Datadog does not say whether `entries` merge or replace. The update sends every stored entry plus the changes, and refuses when a stored entry cannot be read. (Task 5.)
5. **A filter value that changes the query.** `a" OR env:"b`, `x} by {y` and a newline are each refused or stay inside the quotes. (Task 2.)

## Tools

Reads: `datadog_cost_list`, `datadog_cost_metric_list`, `datadog_cost_tag_key_list`, `datadog_cost_anomaly_list`, `datadog_cost_anomaly_get`, `datadog_cost_recommendation_list`, `datadog_budget_list`, `datadog_budget_get`.

| Write | mutates | recoverable | scope | pre-state |
| --- | --- | --- | --- | --- |
| `datadog_budget_create` | `datadog.budget.create` | true (a delete undoes it) | `site:<DD_SITE>`, default `site:datadoghq.com` | none |
| `datadog_budget_update` | `datadog.budget.update` | false | `budget:<budgetId>` | `budgetPreState(raw)` |
| `datadog_budget_delete` | `datadog.budget.delete` | false | `budget:<budgetId>` | `budgetPreState(raw)` |

---

### Task 1: Client, metric and tag-key reads

**Files:**
- Create: `connectors/datadog/src/client.ts`, `src/tools/metadata.ts`, `test/fixtures.ts`, `test/metadata.test.ts`
- Modify: `connectors/datadog/src/tools.ts`

**Interfaces (produces):**
- `client.ts`: `interface DatadogClient { get(path): Promise<unknown>; post(path, body): Promise<unknown>; send(method, path, body): Promise<unknown> }`, `datadogClient(fetch?: JsonFetch)`, `datadogSite(): string`, `idArg`, `metricArg` (the `METRIC` pattern; Task 2 reuses it), `orNotFound(fn, missing)`, `requiredList(root, path: readonly string[], endpoint): unknown[]`, `withQuery(path, params)`.
- `tools.ts`: `type DatadogServer = ConsentServer & { tool: (...args: never) => unknown }` (the write registrar needs it), `interface DatadogDeps { fetch?: JsonFetch; now?: () => number }`, `registerDatadogTools(server: DatadogServer)`, `registerDatadogToolsWith(server, deps)`.
- `tools/metadata.ts`: `registerMetadataTools(reg, client, now)`.

`client.post` is `send("POST", ...)` over `createJsonSender`, not `createJsonPoster`, whose error text has no method and would not match the status reader. `orNotFound` reads the status from the anchored error prefix, as `connectors/cloudzero/src/client.ts` does. If `jsonApiStatus` (branch `dev/asaf/cost-tools-split`) has merged by then, use that instead.

`datadog_cost_metric_list { month?, provider? }` (default: this UTC month) makes both metadata requests and answers `{ month, items: [{ metric }], dominantCurrency }`. `datadog_cost_tag_key_list { metric? }` answers `{ items: [{ key, sources, description, exampleValues }] }`; `details` is optional in the reply, so `description` may be null and `exampleValues` empty.

- [ ] **Step 1: Failing tests.** The monitor and incident requests are unchanged; `month` defaults from an injected clock and is sent as `filter[month]`; an empty currency list gives `dominantCurrency: null`; a 200 without `data` throws naming the endpoint and quoting nothing; with `DD_SITE=datadoghq.eu` requests go to `https://api.datadoghq.eu`.
- [ ] **Step 2:** `bun test connectors/datadog`: FAIL.
- [ ] **Step 3:** Implement, with `DATADOG_TOOL_NAMES` rewritten in the multi-line form.
- [ ] **Step 4:** `bun run sync:tool-names` and check that it added the two new names, then `bun test connectors/datadog scripts/connector-tool-contract.test.ts scripts/connector-boot.test.ts`: PASS. Add an entry to `scripts/connector-tool-contract/arg-overrides.ts` only on a failure.
- [ ] **Step 5:** Commit `feat(datadog): list cloud cost metrics and tag keys`.

### Task 2: Cost list

**Files:** Create `src/query.ts`, `src/cost-row.ts`, `src/tools/costs.ts`, `test/query.test.ts`, `test/cost-list.test.ts`; modify `src/tools.ts`.

**Interfaces (produces):**
- `query.ts`: `tagKeyArg`, `filtersArg` (0-10 keys, 1-50 values each), `costScope(metric, filters, groupBy): string`, `dailyCostQuery(metric, filters, groupBy): string`.
- `cost-row.ts`: `costRows(root: unknown, options: { groupBy: readonly string[]; groupLimit: number; startMs: number; endMs: number }): { items: CostRow[]; skipped: number; groupsLeftOut: number; amountLeftOut: number }`.

Query text:

```text
costScope("aws.cost.amortized", {}, [])
  -> aws.cost.amortized{*}
costScope("aws.cost.amortized", { service: ["ec2"], "!env": ["dev", "qa"] }, ["service"])
  -> aws.cost.amortized{(service:"ec2") AND !env:"dev" AND !env:"qa"} by {service}
dailyCostQuery(...)
  -> sum:<costScope>.rollup(sum, daily)
```

Each piece is documented (`key:"value"`, `OR` in parentheses, `AND`, a leading `!`), but the combination, and quoted values in a budget's query, are UNVERIFIED.

Request attributes: `{ from, to, interval: 86400000, queries: [{ data_source: "cloud_cost", name: "cost", query }], formulas: [{ formula: "cost" }] }`.

`datadog_cost_list { metric, sinceMs?, untilMs?, groupBy?, filters?, groupLimit? }`: `costWindow` with `defaultDays: 7`, `maxDays: 92`; `groupBy` 0-4 keys; `groupLimit` 1-500, default 50. Groups are ranked by the absolute value of their total, and rows keep that order, then the date. `amountLeftOut` is the signed sum of the left-out groups. A series with no finite point is dropped before the ranking: it takes no `groupLimit` slot and is not in `groupsLeftOut`; a point that is neither `null` nor a finite number adds to `skipped` and to no total. Answer: `{ items, nextCursor: null, skipped, groupsLeftOut, amountLeftOut }`. The description says that recent days are incomplete until the provider's bill arrives, that `metric` comes from `datadog_cost_metric_list`, and that metrics overlap (amortized and on-demand views of one spend), so they are never added together.

Every `groupBy` key is a Datadog tag, so its group is named `tag:<key>`, the kit's convention. The unit is `series[i].unit?.[0]?.name` (an array here, a single object on a budget). A group tag is split at its first `:`. A `groupBy` key missing from a series has value `null`. Datadog's own `N/A` is kept as written. A time of 1e11 or more is read as ms, a smaller one as seconds.

- [ ] **Step 1: Failing tests.** The query strings above, exactly; the hostile values from Review Focus 5, plus `foo\`, `a*`, a carriage return, a NUL, the keys `!!env`, `env:prod` and `service} by {x`, a hostile metric and a duplicate `groupBy` key; the request body (`data_source: "cloud_cost"`, one request per call); times in seconds and in ms give the same rows; 8-hour points, weekly points, a duplicated day, unsorted times and a time that is not a finite integer each throw; one point throws for a 7-day window (the message says to ask for one day) and is accepted for a one-day window; empty `times` and `series` give no items; a `null` point is absent and `skipped` stays 0; 3 groups with `groupLimit: 2` keep the two largest and report `groupsLeftOut: 1` with its amount; a large credit (a negative total) outranks a small charge, and left-out groups of +5 and -3 report 2; an all-`null` series and a `["bad", null]` series take no slot; `"bad"` raises `skipped` and no total; `values` and `series` of different lengths throw, and so does a `values[i]` whose length differs from `times`; a 200 with `errors` throws; a 93-day window makes no request; `attributes.unit` is `dollar` and `currency` is null.
- [ ] **Step 2:** `bun test connectors/datadog`: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Sync tool names; the connector and contract tests PASS.
- [ ] **Step 5:** Commit `feat(datadog): read cloud cost as the cost kit's rows`.

### Task 3: Anomalies and recommendations

**Files:** Create `src/anomaly.ts`, `src/recommendation.ts`, `src/tools/anomalies.ts`, `src/tools/recommendations.ts`, `test/anomaly.test.ts`, `test/recommendation.test.ts`; modify `shared/cost-kit.ts` (`SavingEstimate.period` becomes `"day" | "month" | "year"`), `src/tools.ts`.

**Interfaces (produces):**
- `anomaly.ts`: `DatadogAnomaly { id, provider, start, end, actualCost, anomalousCostChange, maxCost, dimensions, correlatedTags, query, dismissal: { cause, message, updatedAt } | null }`; `datadogAnomaly(raw): DatadogAnomaly | null` (null without a uuid). `start`, `end` and `updatedAt` are ISO strings or null.
- `recommendation.ts`: `datadogRecommendation(raw): (Recommendation & { resourceKey, effort, risk, dailyCost: number | null, generatedAt }) | null` (null without an id). `provider` = `cloud_provider`; `status` = `status`. `saving` is `{ amount, period: "day", currency }`; `service` = `resource_type`; `resource` = `resource_id`; `type` = `recommendation_type`; `description` = `recommender_id`; `category`, `accountId`, `resourcesAffected`, `createdAt` and `documentationUrl` are null; `generatedAt` = `timestamp`.

Tools:
- `datadog_cost_anomaly_list { sinceMs?, untilMs?, state?: "unresolved" | "resolved", providers?: string[], limit?, offset? }`. The window is both or neither, and `untilMs` must be after `sinceMs`; either refusal makes no request. `state` defaults to `unresolved` (`dismissal_cause=none`); `resolved` sends `all`. There is no choice for both, since Datadog does not say what an omitted cause returns. Each of `providers` (at most 10) is one repeated `provider_ids`. `limit` 1-200, default 50. Answers `{ items, totalCount, nextOffset, skipped }`, where `nextOffset` is `offset` plus the raw count, or null when the page is empty or that sum reaches `totalCount`. When `totalCount` cannot be read, it is null only after a page shorter than `limit`.
- `datadog_cost_anomaly_get { anomalyId }`.
- `datadog_cost_recommendation_list { view?, filter?, limit?, cursor? }`. `view` is `all`, `active`, `dismissed`, `open`, `in-progress` or `completed`, default `active`; `filter` is at most 1024 characters with no control character; `limit` 1-500, default 50; sorted by `@potential_daily_savings` DESC; answers `{ items, nextCursor, skipped }`. The description says that savings are per day, that `id` can change with each daily run while `resourceKey` names the resource, and that status can be changed only in Datadog.

- [ ] **Step 1: Failing tests.** Each mapper on the OpenAPI example; `user@example.com` from the `updated_by` fixture appears in no answer; a saving that is not a number is null; `sinceMs` alone and a reversed window are refused with no request; paging ends at `totalCount`, on an empty page, and, without a readable total, after a short page; the recommendation request body and `page[token]`; a 404 gives `no Datadog cost anomaly <id>`.
- [ ] **Step 2:** `bun test connectors/datadog`: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Sync tool names; `bun run typecheck`; connector, `shared` and contract tests PASS.
- [ ] **Step 5:** Commit `feat(datadog): read cost anomalies and recommendations`.

### Task 4: Budget reads

**Files:** Create `src/budget.ts`, `src/tools/budgets.ts`, `test/budget.test.ts`; modify `src/tools.ts`.

**Interfaces (produces):**
- `DatadogBudgetEntry { month: string /* YYYY-MM */, amount: number | null, tags: Record<string, string>, actual: number | null, forecast: number | null }`.
- `DatadogBudget = Budget & { id, metricsQuery, startMonth, endMonth, totalAmount, entries: DatadogBudgetEntry[], entriesSkipped, costError: string | null }`.
- `datadogBudget(raw, meta, nowMs): DatadogBudget | null` (null without id or name). `limit` is the sum of this UTC month's entries, or null when there are none or one cannot be read. `period` is `MONTHLY`, `type` `COST`, `unit` = `costs_unit.name`, `currency` null. `startDate` and `endDate` are the first day of `start_month` and the last day of `end_month`. `costError` = `meta.error` when it is not empty.
- `readBudget(client, id, params?): Promise<{ raw: Record<string, unknown>; meta: unknown }>`; `budgetPreState(raw)` keeps `id`, `name`, `metrics_query`, `tags`, `start_month`, `end_month`, `total_amount` and each entry's `month`, `amount`, `tag_filters`.

`datadog_budget_list {}` answers `{ items, skipped }`; the listing holds no entries, so `limit` is null there and the description points to the get. `datadog_budget_get { budgetId }` reads the budget with no parameters first. When this UTC month is inside `start_month`..`end_month`, it reads again with `actual=true`, `forecast=true`, `start` = `Date.UTC(y, m, 1)` and `end` = `Date.UTC(y, m + 1, 1)` (epoch ms; whether `end` is exclusive is UNVERIFIED), and `actualSpend` and `forecastedSpend` come from `costs`. Outside those months there is one request and both are null.

- [ ] **Step 1: Failing tests.** Both OpenAPI examples; months 202501 and 202513 (the second is dropped and counted); `created_by`, `updated_by` and `org_id` never appear; a non-empty `meta.error` reaches `costError` and leaves spend null; the second read's `start` and `end` are the exact ms of the injected clock's month, December included; an ended budget makes one request; a 404 names the budget.
- [ ] **Step 2:** `bun test connectors/datadog`: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Sync tool names; connector and contract tests PASS.
- [ ] **Step 5:** Commit `feat(datadog): read cloud cost budgets`.

### Task 5: Budget writes

**Files:** Create `src/budget-body.ts`, `src/tools/budget-writes.ts`, `test/budget-writes.test.ts`; modify `src/tools.ts`, `nimbus.extension.json` (`hitlRequired: ["write", "delete"]`), `scripts/connector-write-scope/data.ts`, `scripts/connector-tool-contract/arg-overrides.ts`, `docs/standalone-launcher.md` (48 and 54 become 47 and 55; `standalone/src/launcher-eligibility.test.ts` recomputes and asserts them).

**Interfaces (produces):** `entriesRefusal(entries, groupBy?): string | undefined`, `createBody(args)`, `updateBody(raw, args)`.

An entry is `{ month: "YYYY-MM", amount, tags? }`: amount above 0 and at most 1e12; 1-600 entries; no two with the same month and tags.

Both bodies are `{ data: { type: "budget", id?, attributes } }`, with `attributes` built from this list only: `name`, `metrics_query`, `start_month`, `end_month`, `total_amount`, `entries` (`month`, `amount`, `tag_filters`), and on an update `tags` when the stored budget has it. `attributes.id` is never sent, because it would win over `data.id`. An entry without tags has no `tag_filters`. The validate call sends the same body without `tags`.

- **create** `{ name, metric, filters?, groupBy?, entries }`: `groupBy` 0-2 keys, and each entry's `tags` has exactly those keys. `metrics_query` is `costScope(...)`; `start_month`, `end_month` and `total_amount` come from the entries; no id is sent. The description says a repeated call makes a second budget.
- **update** `{ budgetId, name?, entries? }`: at least one of the two. Reads the budget first (`readBudget(client, id)`, no parameters, as delete does), replaces the stored entry with the same month and tags or adds a new one, and sends the whole budget. Tags match whatever their order. Entry tag keys must match the stored entries'. `start_month` and `end_month` are the smallest and largest of the stored bounds and every entry, so the months may widen and never narrow; `total_amount` is summed again over all entries. It refuses, before any write, a stored budget with another id, no entries, or an entry whose month, amount or `tag_filters` cannot be read. The metric, filters and grouping cannot be changed. The description says that an entry cannot be removed, and that a change made by someone else between the read and the write is overwritten.
- **delete** `{ budgetId }`: reads first, then DELETE; answers `{ ok: true, budgetId }`. The description says the budget's custom forecast goes with it.
- Create and update call `POST /api/v2/cost/budget/validate` with the body first. Anything but `data.attributes.valid === true` stops before the PUT, with Datadog's `errors` in the message (at most 5, 200 characters each).
- A PUT whose reply does not name the budget (for an update, the same id) throws `Datadog's reply did not confirm the budget; the change was sent, read it back before retrying`.
- Create and update answer `{ ok: true, budget }`, mapped by `datadogBudget`.
- Local refusals run in `refuseBefore` and again in the handler. None contains "is not set" or "must be set".

- [ ] **Step 1: Failing tests.** Exact bodies for create and update; the validate call comes first, and `valid: false` or an empty reply makes no PUT; Review Focus 3 and 4 (an entry with an unreadable amount refuses the update; `costs` and the read-only attributes are never sent back; an existing entry of another month, and one of the same month with other tag values, are still in the body; tags given in another order replace the stored entry instead of adding one; a name-only update sends every stored entry; missing or empty `entries`, an unreadable month, a malformed `tag_filters` and a reply with another id each refuse with no validate call and no PUT); duplicate entries and mismatched tag keys are refused in both modes with no request; a DELETE 204 is success; standalone: writes are listed only to a client that can ask, `budget:b_2` is out of scope when only `budget:b_1` is allowed, a create needs `site:datadoghq.com`, and pre-states are recorded.
- [ ] **Step 2:** `bun test connectors/datadog`: FAIL.
- [ ] **Step 3:** Implement. Add a `datadog` table to `DATA_WRITES` with the three cases (create with `entries`, update with `name: "contract"`), and `["datadog", { entries: [{ month: "2027-01", amount: 1 }] }]` to `ARG_OVERRIDES`: the generic fixture cannot fill a list of objects.
- [ ] **Step 4:** Sync tool names; the four audits; connector tests and `scripts/connector-write-scope.test.ts scripts/write-registration-shape.test.ts scripts/connector-tool-contract.test.ts scripts/connector-boot.test.ts standalone/src/launcher-eligibility.test.ts standalone/src/launcher.test.ts` PASS.
- [ ] **Step 5:** Commit `feat(datadog): create, update and delete cloud cost budgets behind consent`.

### Task 6: Docs, sandbox test and gates

**Files:** `connectors/datadog/README.md`, `nimbus.extension.json` (description), `test/sandbox.test.ts`, `docs/configuration.md` (write scope kinds, and `datadog` in the "Redirects" list), `docs/adding-a-connector.md:88` (it cites `datadog` as having two lists), `ROADMAP.md`, the design's step 9 row.

- [ ] **Step 1:** Sandbox tests: live reads when `DD_API_KEY` and `DD_APP_KEY` are set; a live budget create, update, read-back and delete only when `DATADOG_SANDBOX_COST_METRIC` is set too. The budget is named with a UUID and removed in a `finally`. The read-back asserts the original entry survived the update.
- [ ] **Step 2:** README: every tool, variable, permission and write; the unverified shapes; the daily saving period; what the API cannot do (recommendation status, anomaly dismissal).
- [ ] **Step 3:** `bun run check`: PASS. Check each of the 13 tools' registrar by hand.
- [ ] **Step 4:** Commits `test(datadog): live sandbox reads and budget writes` and `docs(datadog): the cloud cost tools`.

Hand-off to the gateway: catalog regeneration, three write rows for the owner's ruling, and `"day"` as a new saving period.
