# Cost step 8: the CloudZero connector — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A new `cloudzero` connector: cost, dimension, view, budget, insight and recommendation reads, and budget create / update / delete plus insight-status and recommendation-status writes, each behind the consent kit.

**Architecture:** One HTTP connector over CloudZero API v2 (`https://api.cloudzero.com`, fixed), built like `vantage`: `server.ts` a bootstrap on `createConnectorServer`, `tools.ts` the surface, one mapper module per object. The shared `env-json-api.ts` getter and sender carry every request; cost rows and budgets use `shared/cost-kit.ts`.

**Tech Stack:** Bun, TypeScript strict, zod 4, `shared/consent-kit.ts`, `shared/env-json-api.ts`, `shared/cost-kit.ts`, `scripts/connector-tool-harness.ts`.

**Spec:** `docs/superpowers/specs/2026-12-20-cost-connectors-design.md` (step 8 row and its 2026-12-22 rulings). API facts: the docs capture of 2026-12-22, summarised under "Docs check" below; every reply shape is UNVERIFIED against a live account.

## Global Constraints

- Every CLAUDE.md non-negotiable: consent is structural (every write through `createWriteToolRegistrar`, checked by hand per tool); credentials from `process.env` only, no Vault; no `any`; `server.ts` a bootstrap only; LF line endings; no backslash in a Bash heredoc.
- The base URL is the constant `https://api.cloudzero.com`. No env var or argument changes it, so the key never goes elsewhere. Manifest `permissions.network`: `["api.cloudzero.com"]`.
- Auth: `Authorization: <CLOUDZERO_API_KEY>` — the raw key, **no `Bearer` prefix** (CloudZero's authorization page says so explicitly).
- **Two client configs** (`client.ts`), same base, label `CloudZero` and `fetch` (left `undefined` unless a test injects one, so `stubFetch` sees every request), each with a getter and a sender:
  - `testable`, for `/v2/views`, `/v2/budgets`, `/v2/insights` (the endpoints that document test mode). Headers come from a custom factory, `() => ({ ...envAuthHeaders({ env: "CLOUDZERO_API_KEY", scheme: "" })(), ...testHeader() })`, where `testHeader()` reads `CLOUDZERO_TEST_KEY` **at call time** and returns `{ "cloudzero-test-key": value }` or `{}`.
  - `plain`, for `/v2/billing/*` and `/v2/optimize/*`, which document no test mode: `envAuthHeaders({ env: "CLOUDZERO_API_KEY", scheme: "" })` only.
- `CLOUDZERO_TEST_KEY` (optional): the `testable` requests then run in CloudZero's isolated test data (kept about an hour), **reads included**: a read in test mode sees only what writes with the same key made, so views, budgets and insights read empty and a live id is not found, while costs, dimensions and recommendations still show live data. Every answer from a `testable` request carries `testMode: true` while the key is set; the README and those tools' descriptions say what test mode shows. `cloudzero_recommendation_update` **refuses while `CLOUDZERO_TEST_KEY` is set**, before any request (in `refuseBefore` and the handler): "CloudZero documents no test mode for recommendations; unset CLOUDZERO_TEST_KEY to change a live recommendation". Every test that sets the variable restores it (all test files share one process).
- Every write with a body sends `cloudzero-idempotency-key: <crypto.randomUUID()>` (fresh per tool call) through `createJsonSender`'s fourth argument, `send(method, path, body, { "cloudzero-idempotency-key": randomUUID() })`; DELETE sends the key too, and no `Content-Type` (the kit sends none without a body).
- A model-chosen id (`budgetId`, `viewId`, `insightId`, `recommendationId`) matches `ID = /^[A-Za-z0-9_.:-]{1,128}$/` at the schema (message "a CloudZero id: letters, digits, '_', '.', ':' and '-' only, 1 to 128 characters"), `.` and `..` alone refused, and is `encodeURIComponent`-encoded in a path.
- A cursor is 1–8192 characters of printable ASCII (`0x21`–`0x7E`, checked by a char-code refine), message "cursor must be the nextCursor of a previous page". The `nextCursor` the connector returns is checked against the same rule on the way out (one that fails it ends the listing with `nextCursor: null` and is never handed to the model).
- **Query strings are built once with `URLSearchParams`**, raw values in (`append` per repeated key), so nothing is encoded twice; `filters` goes in as `JSON.stringify(filters)`.
- `GROUP_DIMENSION = /^[A-Za-z][A-Za-z0-9_.:/ +=@-]{0,127}$/` for `groupBy`; `FILTER_DIMENSION` the same with an optional leading `!`, for `filters` keys only. A filter value is 1–256 characters with no control character (char-code refine: biome refuses control characters in a regex).
- Never return a view's alert recipients: `connections.email.addresses`, `connections.slack[]`, `created_by`, `owner`. A view is mapped by an explicit allow-list of fields, never by spreading the raw object. Recipients appear only as counts. An error for "a 200 without the expected key" names the endpoint and never quotes the body. A view's `filter` can hold email-valued tag values (`Tag:owner`); they are returned as cost data and the README says so.
- A `CostGroup` name is the dimension id, except a `Tag:<key>` dimension, which becomes `tag:<key>` (the cost kit's tag convention); recorded in the README.
- A write whose reply does not confirm it (a delete naming another id, a recommendation reply not naming the id) throws "CloudZero's reply did not confirm <what>; the change was sent, read it back before retrying". A delete reply with no `budget` at all is success.
- Budget create and update descriptions say that alert thresholds alert the view's recipients, so the consent prompt shows who is reached.
- A money string (`"1000.00"`) is read with `strictNumber`; an unreadable amount is `null` and counted in `skipped` where a list has one, never 0. Currency is `null` everywhere: CloudZero writes "dollar amount" in prose but returns no currency code, and the spec forbids assuming USD.
- Errors: the shared kits throw `CloudZero <status>: <snippet>` / `CloudZero <METHOD> <path> <status>: <snippet>`. A 404 on a get becomes `no CloudZero <object> <id>`. A 429 keeps the kit's message and adds nothing (the description already states the limit). A 200 body whose expected key is missing (`budgets`, `budget`, `insights`, `insight`, `views`, `costs`, `dimensions`, `recommendations`, `recommendation`) is an error naming the endpoint, never an empty page.
- `mutates` service prefix `cloudzero` (the directory name). Hand-off: "add `cloudzero` to `CONNECTOR_SERVICE_IDS`".
- New-connector chores: root `package.json` `exports` entry `"./cloudzero"`; `scripts/connector-gates.test.ts` count 101 → 102 on purpose; `private: true`; no new dependency; prose counts found with `git grep -nw 101` and each changed count derived by `ls connectors/*/src/server.ts | wc -l`.
- `CLOUDZERO_TOOL_NAMES` in the multi-line, trailing-comma form (`sync:tool-names` skips a one-line list).

## Review Focus

1. **A view's recipients never leak.** `cloudzero_view_list` / `_get` answers, errors and the pre-state of any write contain none of the fixture's email address or Slack channel name, while `emailCount`, `slackChannelCount` and `includeAllOrganizers` are right. (Task 1 test, fixture with both recipient kinds.)
2. **An update means the same thing whether PATCH merges or replaces.** CloudZero does not say whether `planned_limits` and `alerts` merge. The update starts from the RAW read: every stored key and amount string kept verbatim; a given month overrides the stored key whose first 7 characters match, written under that original key; a new month gets `YYYY-MM-01T00:00:00+00:00`. So either server behaviour gives the same budget, and no stored key is duplicated or dropped. (Task 4 tests: read has `2027-01-01T00:00:00Z` "100" + Feb, update gives Feb + Mar → body keeps the `Z` January key and its "100", Feb new, Mar new; a read key that is not a date is sent back untouched.)
3. **Test mode cannot reach a live recommendation, and says what it shows.** With `CLOUDZERO_TEST_KEY` set, `cloudzero_recommendation_update` makes no request in either mode; view, budget and insight requests carry the test header and their answers `testMode: true`; billing and optimize requests carry nothing extra. (Task 1 and Task 5 tests.)
4. **The 60-a-day cost read never pages on its own, and its cursor works.** One request per call; two calls minutes apart without `untilMs` send identical window parameters (so a cursor's query matches); a hostile cursor, dimension or filter is refused or encoded exactly once. (Task 2 tests.)
5. **A bulk API used for one id.** The recommendation write sends exactly `recommendation_ids: [id]`, and its answer is checked to name that id; any other reply shape is an error, not a success. (Task 5 test.)

---

## Docs check (2026-12-22)

From CloudZero's API reference (OpenAPI 3.1 embedded in each `docs.cloudzero.com/reference/*.md` page):

| Endpoint | Method, path | Notes |
| --- | --- | --- |
| costs | GET `/v2/billing/costs` | `start_date` required (ISO datetime with time part), `end_date`, `granularity` hourly/daily/weekly/monthly, `group_by` repeated, `filters` URL-encoded JSON `{dim: [values]}` with `!` negation, `cost_type` (8 values, default `real_cost`), `cursor`. 10,000 rows a page, sorted `usage_date asc`. **60 requests a day**, shared with `/v2/ai_signals/costs`; cursor pages do not count; 410 on an expired cursor. Reply `{costs: [{usage_date, cost, <dim>: value}], pagination}` |
| dimensions | GET `/v2/billing/dimensions` | `include_hidden`. Reply `{dimensions: [{id, name}]}` |
| views | GET `/v2/views`, `/v2/views/{id}` | `limit`, `cursor`, `sort_order`. View: id, name, filter, principal_dimension, connections (recipients), notifications, visibility, created_by, owner, last_updated, source_view_id, anomalies (deprecated, gone 2027-01-01) |
| budgets | GET `/v2/budgets` (+ `expand=current`), GET/PATCH/DELETE `/v2/budgets/{id}`, POST `/v2/budgets` | Body `{name, view: {id}, planned_limits: {monthly: {"2027-01-01T00:00:00+00:00": {amount: "1000.00"}}}, alerts: {"80": "Y"}}`; create needs name (unique within the view), planned_limits, view. Every write answers 200 `{budget}`; delete answers `{budget: {id}}`. Merge vs replace on PATCH: not stated |
| insights | GET `/v2/insights` (`status`, `effort` filters), GET/PATCH `/v2/insights/{id}` | Status `new / in_progress / on_hold / addressed / ignored`. From 2027-01-01 anomalies are no longer insights (they move to `/v2/incidents`) |
| recommendations | GET `/v2/optimize/recommendations` (`limit` default 60000, `offset`, `cursor`, `status`), GET `/{id}`, PATCH `/v2/optimize/recommendations` (bulk) | Status `not_started / in_progress / addressed / ignored`. Body `{recommendation_ids: [..], updates: {status}, reason ≤256}`. No test mode, no idempotency documented; 422 `{detail: [...]}` |

Scopes (per key): `billing:read_costs`, `billing:read_dimensions`, `views:read_views`, `views:read_view`, `budgets:read_budgets|read_budget|create_budget|update_budget|delete_budget`, `insights:read_insights|read_insight|update_insight`, `optimize:list_recommendations|get_recommendation|update_recommendations`.

## Tools

Reads: `cloudzero_cost_list`, `cloudzero_dimension_list`, `cloudzero_view_list`, `cloudzero_view_get`, `cloudzero_budget_list`, `cloudzero_budget_get`, `cloudzero_insight_list`, `cloudzero_insight_get`, `cloudzero_recommendation_list`, `cloudzero_recommendation_get`.

Writes (scope env `NIMBUS_MCP_CLOUDZERO_WRITE_SCOPE`, kinds `view`, `budget`, `insight`, `recommendation`):

| Tool | mutates | recoverable | scope | pre-state |
| --- | --- | --- | --- | --- |
| `cloudzero_budget_create` | `cloudzero.budget.create` | true (a delete undoes it) | `view:<viewId>` | — |
| `cloudzero_budget_update` | `cloudzero.budget.update` | false | `budget:<budgetId>`, and also `view:<viewId>` when `viewId` is given (`scopeTargetsOf`: moving a budget changes who is alerted) | the raw budget cut to an allow-list |
| `cloudzero_budget_delete` | `cloudzero.budget.delete` | false | `budget:<budgetId>` | the raw budget cut to an allow-list |

The budget pre-state allow-list: `id, name, view, planned_limits, alerts, cost_type, granularity, created, last_updated` (a budget holds no recipients), so a restore is faithful.
| `cloudzero_insight_update` | `cloudzero.insight.update` | false | `insight:<insightId>` | the mapped insight |
| `cloudzero_recommendation_update` | `cloudzero.recommendation.update` | false | `recommendation:<recommendationId>` | the mapped recommendation |

---

### Task 1: Scaffold, client, dimensions and views

**Files:**
- Create: `connectors/cloudzero/{README.md,nimbus.extension.json,package.json,tsconfig.json}` (README a stub here, completed in Task 6), `src/server.ts`, `src/tools.ts`, `src/client.ts`, `src/view.ts`, `test/fixtures.ts`, `test/view.test.ts`, `test/reads.test.ts`
- Modify: root `package.json` (`exports`), `scripts/connector-gates.test.ts` (101 → 102)

**Interfaces:**
- Produces: `client.ts` — `CLOUDZERO_BASE = "https://api.cloudzero.com"`, `ID`, `idArg`, `cloudzeroStatus(err): number | undefined` (regex `^CloudZero (?:[A-Z]+ \S+ )?(\d{3}):`), `orNotFound(fn, missing)`, `cloudzeroClients(fetch?): { testable: {get, send}, plain: {get, send} }` (the two configs in Global Constraints), `testMode(): boolean` (reads `CLOUDZERO_TEST_KEY` at call time), `withTestMode(answer)` (adds `testMode: true` when set), `cursorArg`, `checkedNextCursor(raw): string | null`.
- Produces: `view.ts` — `CloudzeroView {id, name, principalDimension, filter: Record<string, string[]>, visibility, lastUpdated, notifications: {weekly, monthly} | null, alertRecipients: {emailCount, slackChannelCount, includeAllOrganizers}}`, `cloudzeroView(raw): CloudzeroView | null` (null without id or name).
- Produces: `tools.ts` — `registerCloudzeroTools(server)`, `registerCloudzeroToolsWith(server, deps: {fetch?, now?})`, `CLOUDZERO_TOOL_NAMES`.

- [ ] **Step 1: Failing tests.** `view.test.ts`: the mapper keeps the allow-listed fields, counts 2 emails + 1 Slack channel, and `JSON.stringify(result)` contains neither fixture address nor the Slack channel name nor `created_by`'s user id; a view without `id` maps to null. `reads.test.ts` (gateway mode, `stubFetch`): `cloudzero_dimension_list` GETs `https://api.cloudzero.com/v2/billing/dimensions` with header `Authorization` exactly the key (no `Bearer`), answers `{items: [{id, name}]}`; `cloudzero_view_list` sends `limit` and an encoded `cursor`, answers `{items, nextCursor, skipped}`; `cloudzero_view_get` of an unknown id (404) throws `no CloudZero view v_9`; a hostile id (`a/../b`, `..`) is refused at the schema; with `CLOUDZERO_TEST_KEY=t1` the view request carries `cloudzero-test-key: t1`; a 200 without `views` throws naming `/v2/views`.
- [ ] **Step 2:** Run `bun test connectors/cloudzero` — FAIL (module not found).
- [ ] **Step 3:** Write the scaffold (copy `vantage`'s `package.json`/`tsconfig.json` shape; manifest `id: com.nimbus.cloudzero`, `hitlRequired: []` for now, `network: ["api.cloudzero.com"]`), `client.ts`, `view.ts`, and the three read tools. List `limit`: 1–500, default 100.
- [ ] **Step 4:** `bun test connectors/cloudzero` PASS; then `bun test scripts/connector-tool-contract.test.ts scripts/connector-boot.test.ts scripts/connector-gates.test.ts scripts/exports-map.test.ts` — add `ARG_OVERRIDES.cloudzero` only on failure.
- [ ] **Step 5:** `bun run sync:tool-names`, `bun run audit:tool-names`, biome, typecheck; commit `feat(cloudzero): a new connector, with dimension and view reads`.

### Task 2: Cost list

**Files:** Create `src/cost-row.ts`, `test/cost-row.test.ts`, `test/cost-list.test.ts`; modify `src/tools.ts`.

**Interfaces:**
- Consumes: `client.ts`.
- Produces: `cloudzeroCostRow(raw, groupBy: readonly string[]): CostRow | null` — `date` = `utcDay(usage_date)`, `amount` = `strictNumber(cost)` (null → skipped), `currency: null`, `groups` = one `{name: dim, value: string | null}` per `groupBy` entry in order, `usage.projectedRowCount` when present.

Tool `cloudzero_cost_list`: inputs `sinceMs`, `untilMs` (epoch ms, `costWindow` with `defaultDays: 7`, `maxDays: 366`), `groupBy` (0–4 `GROUP_DIMENSION`s), `filters` (record of `FILTER_DIMENSION` → 1–50 values, 0–10 keys), `costType` (the 8-value enum, default `real_cost`), `cursor`. **The default end (no `untilMs`) is the next UTC midnight after now**, so a call minutes later sends the same `end_date` and a cursor still matches its query. Sends, through one `URLSearchParams`: `granularity=daily`, `start_date`/`end_date` as `new Date(ms).toISOString()`, `group_by` appended once per dimension, `filters` as `JSON.stringify(filters)` (only when non-empty), `cost_type`, `cursor`. Returns `CostListPage<CostRow>`; `nextCursor` from `pagination.cursor.next_cursor`. Description (final): states the 60-a-day limit shared with AI-signals costs, that a page from `nextCursor` does not count, that the tool asks for one page per call and never pages on its own, that a cursor must be sent with the same other arguments, that a 410 means the 24-hour cursor expired, and that amounts are in the organization's billing currency, not reported (`currency` null).

- [ ] **Step 1: Failing tests:** row mapping (a group missing from the row is `{value: null}`; a `Tag:Name` group is named `tag:Name`; `"12.5"` and `12.5` both read; `"abc"` and `null` cost → null); the request for `groupBy: ["Tag:Name", "Region"]`, `filters: {"!Account": ["1"]}` decoded back with `URL.searchParams` equals what was given (so it was encoded exactly once); two calls with an injected `now` 10 minutes apart and no `untilMs` send identical `start_date`/`end_date`; exactly one request per call even when `has_next` is true; a cursor passed back is sent once-encoded with the window still sent; `untilMs <= sinceMs` and a 367-day window refused before any request; a filter value with a newline and a `groupBy` starting with `!` refused at the schema; a reply without `costs` throws naming `/v2/billing/costs` without quoting the body.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS + contract test. **Step 5:** commit `feat(cloudzero): read cost as the cost kit's rows`.

### Task 3: Budget, insight and recommendation reads

**Files:** Create `src/budget.ts`, `src/insight.ts`, `src/recommendation.ts` and a test each, plus `test/object-reads.test.ts`; modify `src/tools.ts`.

**Interfaces:**
- Produces `budget.ts`: `CloudzeroBudget = Budget & {id, viewId: string | null, monthlyLimits: {month: "YYYY-MM", amount: number | null}[], alerts: {percent: number, enabled: boolean}[], created: string | null, lastUpdated: string | null}`; `cloudzeroBudget(raw, nowMs): CloudzeroBudget | null`: `type` = `cost_type`, `period` = `granularity`, `limit` = `strictNumber(current.planned)` else this UTC month's planned amount else null, `actualSpend` = `strictNumber(current.actual)` else null, `unit`/`currency`/`forecastedSpend` null, `startDate`/`endDate` the current UTC month's first and last day when `current` is present, else null; months sorted ascending, `month` from the key's first 7 characters when they form a real `YYYY-MM`, else the entry is dropped and counted; alerts sorted by percent, `enabled` = value `"Y"`.
- Produces `insight.ts`: `CloudzeroInsight {id, title, status, effort, category, costImpact: number | null, description, link, created, lastUpdated}` — description cut at 2000 characters, `link` kept only when it parses as an `http:`/`https:` URL, else null; `recommendation.ts`: `cloudzeroRecommendation(raw): Recommendation & {effort, workItem: string | null, costImpactLast30Days: number | null, realizedSavingsLast30Days: number | null}` built from an allow-list (never `metadata`, `suggested_actions`, `cost_graph_filters`, `last_updated_reason`): `saving = {amount: costImpactLast30Days, period: "month", currency: null}`, `provider` = first `cloud_provider`, `accountId` = first `account`, `service` = first `service`, `resource` = `resource_name ?? resource`, `description` = `title`, `type` = `recommendation_type_id`, `category` = `category`, `resourcesAffected: null`, `documentationUrl: null`, `createdAt` = `created` as text, `status` = `status`.
- Also produces `budgetPreState(raw)`: the raw budget cut to the pre-state allow-list (Tools section).

Tools: `cloudzero_budget_list` (`expand=current`, `limit`, `cursor`), `cloudzero_budget_get` (`expand=current`), `cloudzero_insight_list` (`status[]`, `effort[]`, `limit`, `cursor`; description notes that from 2027-01-01 CloudZero reports anomalies as incidents, not insights), `cloudzero_insight_get`, `cloudzero_recommendation_list` (`status[]`, `limit` 1–1000 default 100 **always sent** — CloudZero's default is 60000 — and `cursor`; no `offset`; `nextCursor` from `pagination.cursor.next_cursor`; description says CloudZero leaves out recommendations worth under $1 in 30 days by default), `cloudzero_recommendation_get` (Optimize documents no 404: a 404 or a 422 on this GET reads as `no CloudZero recommendation <id>`, marked UNVERIFIED).

- [ ] **Step 1: Failing tests** for each mapper (an unreadable amount is null and a bad month key is dropped and counted; a recommendation without `recommendation_id` is null; none of a fixture's `metadata`/`last_updated_reason` text appears; a `javascript:` link is null) and each tool's URL and answer shape; recommendation requests carry no `cloudzero-test-key` even when it is set; budget and insight answers carry `testMode: true` when it is; a 404 on each get names the object.
- [ ] **Steps 2–5:** FAIL → implement → PASS + contract test → commit `feat(cloudzero): read budgets, insights and recommendations`.

### Task 4: Budget writes

**Files:** Create `test/budget-writes.test.ts`; modify `src/budget.ts` (`budgetCreateBody`, `budgetUpdateBody(read, args)`, `budgetRefusal(args, kind)`), `src/tools.ts`, `nimbus.extension.json` (`hitlRequired: ["write", "delete"]`), `scripts/connector-write-scope.test.ts` (a `cloudzero` `WRITES` entry), `docs/standalone-launcher.md` (counts from the launcher test's failure).

Schemas: `monthlyLimits`: 1–60 of `{month: /^\d{4}-(0[1-9]|1[0-2])$/, amount: positive ≤ 1e12}`, unique months; `alerts`: 0–20 of `{percent: int 1–100, enabled: boolean}`, unique percents; `name` trimmed 1–255. Body amounts are `amount.toFixed(2)`; month keys `${month}-01T00:00:00+00:00`; alerts `{"80": "Y"}`.

- `cloudzero_budget_create {name, viewId, monthlyLimits, alerts?}`: refuses duplicate months or percents (`refuseBefore` and again in the handler); POST `/v2/budgets`; answers `{ok: true, budget}` (mapped; null if the reply holds no `budget`).
- `cloudzero_budget_update {budgetId, name?, viewId?, monthlyLimits?, alerts?}`: refuses when nothing is given ("give at least one of name, viewId, monthlyLimits or alerts"); reads the budget (404 → `no CloudZero budget <id>`), then PATCHes `name`/`view` as given and, for `monthlyLimits` / `alerts`, `budgetUpdateBody(rawRead, args)`: the RAW read maps with every key and amount string verbatim, a given month overriding the stored key whose first 7 characters match (under that key), a new month under `YYYY-MM-01T00:00:00+00:00`, a given percent overriding its stored key — the same result whether CloudZero merges or replaces. The 60-entry cap is on what the caller gives; the body may carry more. The description (final) states the costs: an update never removes a month and cannot zero one (amounts are positive); to stop an alert set `enabled: false`; a change someone else made between the read and the write is overwritten (CloudZero offers no version check); alerts reach the view's recipients.
- `cloudzero_budget_delete {budgetId}`: reads first (unknown id refused, only the GET made), DELETE, answers `{ok: true, budgetId}`; a reply naming another id throws the "did not confirm" message (Global Constraints); a reply with no `budget` is success.
- Every write sends `cloudzero-idempotency-key` (a UUID, different per call); a write with a body also sends `Content-Type: application/json`.

- [ ] **Step 1: Failing tests:** bodies and URLs in gateway mode; the union cases from Review Focus 2; duplicate month and percent refusals with exact messages in both modes; nothing-to-change refusal; unknown id → only a GET; idempotency key present, UUID-shaped, differing between two calls; with `CLOUDZERO_TEST_KEY` the writes carry the test header and answer `testMode: true`; standalone: writes listed only to an eliciting client, out-of-scope create (`view:v_2`) refused with `out of scope: view:v_2 is not in NIMBUS_MCP_CLOUDZERO_WRITE_SCOPE`, an update with `viewId: "v_2"` refused the same way when only `budget:b_1` is in scope, update pre-state `toMatchObject({id: "b_1", name: …, planned_limits: …})` via `approvedStandaloneWrite`.
- [ ] **Step 2:** FAIL. **Step 3:** implement. Add `["cloudzero", { monthlyLimits: [{ month: "2027-01", amount: 1 }] }]` to `ARG_OVERRIDES` in `scripts/connector-tool-contract.test.ts` in this task (the generic fixture cannot fill a month nested three levels deep, and the seed also gets update past its nothing-to-change refusal). No refusal message may contain "is not set" or "must be set" (the contract reads those as a credential refusal). **Step 4:** PASS; then `bun test scripts/connector-write-scope.test.ts scripts/connector-tool-contract.test.ts standalone/src/launcher.test.ts scripts/connector-boot.test.ts` and fix the tables and counts from their failures (the write-scope table gets a row for the `viewId` update case too). **Step 5:** `sync:tool-names`, all four audits, the full suite; commit `feat(cloudzero): create, update and delete budgets behind consent`.

### Task 5: Insight status and recommendation status writes

**Files:** Create `test/status-writes.test.ts`; modify `src/tools.ts`, `scripts/connector-write-scope.test.ts`.

- `cloudzero_insight_update {insightId, status}` (status the insight enum): reads the insight (404 refused), PATCHes `{status}` only, answers `{ok: true, insight}`. Description: changes the status for the whole organization; anomalies stop being insights on 2027-01-01.
- `cloudzero_recommendation_update {recommendationId, status, reason?}` (status the recommendation enum; `reason` ≤ 256, no control characters): refuses in test mode (Global Constraints) in `refuseBefore` and the handler; reads the recommendation (404 refused); PATCHes `/v2/optimize/recommendations` with `{recommendation_ids: [id], updates: {status}, reason?}`; the answer must hold `recommendation_ids` equal to `[id]`, else throws the "did not confirm recommendation <id>" message (Global Constraints); answers `{ok: true, recommendationId, status}`. A 422 `{detail: [...]}` surfaces its first `msg`.

- [ ] **Step 1: Failing tests:** the two bodies and URLs; the test-mode refusal makes no request in gateway and standalone mode; the one-id check; reason with a newline refused at the schema; standalone scope terms `insight:i_1` and `recommendation:rec-1`; pre-states recorded.
- [ ] **Steps 2–5:** FAIL → implement → PASS + repo gates + full suite → commit `feat(cloudzero): set insight and recommendation status behind consent`.

### Task 6: Docs, sandbox and gates

**Files:** `connectors/cloudzero/README.md` (tools, env, scopes per tool, write scope, test mode, the 60-a-day limit, recipients never shown, the union rule, UNVERIFIED list), `test/sandbox.test.ts` (`runSandboxContractTests`; live reads gated on `CLOUDZERO_API_KEY`, one cost call at most; live writes gated on `CLOUDZERO_API_KEY` + `CLOUDZERO_TEST_KEY` + `CLOUDZERO_SANDBOX_VIEW_ID`, run in test mode: create, update with a new month, read back and assert the union, delete, assert gone — cleanup established before the id lookup, by name if needed. Whether a live view id is visible in the test namespace is UNVERIFIED: a create answering 400 or 404 about the view logs that and ends the test as skipped with that reason, rather than failing), `docs/configuration.md` (scope kinds), the prose connector counts, `ROADMAP.md`, the spec's step 8 row.

- [ ] **Step 1:** Write the sandbox test; run `bun test connectors/cloudzero/test/sandbox.test.ts` → all skipped.
- [ ] **Step 2:** Docs. **Step 3:** biome, typecheck, four audits, full suite. **Step 4:** commits `test(cloudzero): …` and `docs(cloudzero): …`.
