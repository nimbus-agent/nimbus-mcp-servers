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
- `CLOUDZERO_TEST_KEY` (optional): when set, every request to an endpoint that documents test mode carries `cloudzero-test-key: <value>`, so writes go to CloudZero's isolated test data (kept about an hour). The Optimize endpoints document no test mode, so **`cloudzero_recommendation_update` refuses while `CLOUDZERO_TEST_KEY` is set**, before any request: "CloudZero documents no test mode for recommendations; unset CLOUDZERO_TEST_KEY to change a live recommendation".
- Every write sends `cloudzero-idempotency-key: <crypto.randomUUID()>`, a fresh key per tool call (CloudZero: "send a key with every write").
- A model-chosen id (`budgetId`, `viewId`, `insightId`, `recommendationId`) matches `ID = /^[A-Za-z0-9_.:-]{1,128}$/` at the schema (message "a CloudZero id: letters, digits, '_', '.', ':' and '-' only, 1 to 128 characters") and is `encodeURIComponent`-encoded in a path; `.` and `..` alone are refused.
- A cursor the model hands back matches `CURSOR = /^[A-Za-z0-9+/=_.:-]{1,4096}$/` ("cursor must be the nextCursor of a previous page") and is always sent `encodeURIComponent`-encoded (CloudZero: "This must be URL Encoded!").
- A dimension id (`group_by`, `filters` keys, view and budget categories) matches `DIMENSION = /^!?[A-Za-z][A-Za-z0-9_.:/ -]{0,127}$/` with the leading `!` allowed only in a `filters` key; a filter value is 1–256 characters with no control character (checked by a char-code refine, not a regex: biome refuses control characters in a regex).
- Never return a view's alert recipients: `connections.email.addresses`, `connections.slack[]`, `created_by`, `owner`. A view is mapped by an explicit allow-list of fields, never by spreading the raw object. Recipients appear only as counts.
- A money string (`"1000.00"`) is read with `strictNumber`; an unreadable amount is `null` and counted in `skipped` where a list has one, never 0. Currency is `null` everywhere: CloudZero writes "dollar amount" in prose but returns no currency code, and the spec forbids assuming USD.
- Errors: the shared kits throw `CloudZero <status>: <snippet>` / `CloudZero <METHOD> <path> <status>: <snippet>`. A 404 on a get becomes `no CloudZero <object> <id>`. A 429 keeps the kit's message and adds nothing (the description already states the limit). A 200 body whose expected key is missing (`budgets`, `budget`, `insights`, `insight`, `views`, `costs`, `dimensions`, `recommendations`, `recommendation`) is an error naming the endpoint, never an empty page.
- `mutates` service prefix `cloudzero` (the directory name). Hand-off: "add `cloudzero` to `CONNECTOR_SERVICE_IDS`".
- New-connector chores: root `package.json` `exports` entry `"./cloudzero"`; `scripts/connector-gates.test.ts` count 101 → 102 on purpose; `private: true`; no new dependency; prose counts found with `git grep -nw 101` and each changed count derived by `ls connectors/*/src/server.ts | wc -l`.
- `CLOUDZERO_TOOL_NAMES` in the multi-line, trailing-comma form (`sync:tool-names` skips a one-line list).

## Review Focus

1. **A view's recipients never leak.** `cloudzero_view_list` / `_get` answers, errors and the pre-state of any write contain none of the fixture's email address or Slack channel name, while `emailCount`, `slackChannelCount` and `includeAllOrganizers` are right. (Task 1 test, fixture with both recipient kinds.)
2. **An update means the same thing whether PATCH merges or replaces.** CloudZero does not say whether `planned_limits` and `alerts` merge. The update reads the budget and sends the full union (read months and thresholds, given ones overriding), so either server behaviour gives the same budget; months are never removed by an update. (Task 4 test: read has Jan+Feb, update gives Feb+Mar → body has Jan, Feb (new), Mar.)
3. **Test mode cannot reach a live recommendation.** With `CLOUDZERO_TEST_KEY` set, `cloudzero_recommendation_update` makes no request in either mode; every other request carries the test header; recommendation reads carry nothing extra. (Task 5 test.)
4. **The 60-a-day cost read never pages on its own** and a hostile cursor, dimension or filter never reaches the URL unencoded. (Task 2 tests: one request per call; `&`, `#`, `/../`, a newline refused or encoded.)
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
| `cloudzero_budget_update` | `cloudzero.budget.update` | false | `budget:<budgetId>` | the mapped budget |
| `cloudzero_budget_delete` | `cloudzero.budget.delete` | false | `budget:<budgetId>` | the mapped budget |
| `cloudzero_insight_update` | `cloudzero.insight.update` | false | `insight:<insightId>` | the mapped insight |
| `cloudzero_recommendation_update` | `cloudzero.recommendation.update` | false | `recommendation:<recommendationId>` | the mapped recommendation |

---

### Task 1: Scaffold, client, dimensions and views

**Files:**
- Create: `connectors/cloudzero/{README.md,nimbus.extension.json,package.json,tsconfig.json}` (README a stub here, completed in Task 6), `src/server.ts`, `src/tools.ts`, `src/client.ts`, `src/view.ts`, `test/fixtures.ts`, `test/view.test.ts`, `test/reads.test.ts`
- Modify: root `package.json` (`exports`), `scripts/connector-gates.test.ts` (101 → 102)

**Interfaces:**
- Produces: `client.ts` — `CLOUDZERO_BASE = "https://api.cloudzero.com"`, `ID`, `idArg`, `CURSOR`, `cursorArg`, `cloudzeroStatus(err): number | undefined` (regex `^CloudZero (?:[A-Z]+ \S+ )?(\d{3}):`), `orNotFound(fn, missing)`, `cloudzeroConfig(fetch?): JsonApiConfig` (headers: `Authorization` raw key via `requiredEnv("CLOUDZERO_API_KEY")`, `Accept: application/json`, plus `cloudzero-test-key` when `CLOUDZERO_TEST_KEY` is set and the request is not under `/v2/optimize` — so the header factory takes the path, or the client builds two configs: `testable` and `optimize`), `testMode(): boolean`.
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

Tool `cloudzero_cost_list`: inputs `sinceMs`, `untilMs` (epoch ms, `costWindow` with `defaultDays: 7`, `maxDays: 366`), `groupBy` (0–4 `DIMENSION`s, no `!`), `filters` (record of `DIMENSION` → 1–50 values, 0–10 keys), `costType` (the 8-value enum, default `real_cost`), `cursor`. Sends `granularity=daily`, `start_date`/`end_date` as `new Date(ms).toISOString()` encoded, each `group_by` repeated, `filters` as `encodeURIComponent(JSON.stringify(filters))`. Returns `CostListPage<CostRow>`; `nextCursor` from `pagination.cursor.next_cursor`. Description (final): states the 60-a-day limit shared with AI-signals costs, that a page from `nextCursor` does not count, that the tool asks for one page per call and never pages on its own, that a 410 means the 24-hour cursor expired, and that amounts are in the organization's billing currency, not reported (`currency` null).

- [ ] **Step 1: Failing tests:** row mapping (a group missing from the row is `{value: null}`; `"12.5"` and `12.5` both read; `"abc"` and `null` cost → null); the request URL for `groupBy: ["Tag:Name", "Region"]`, `filters: {"!Account": ["1"]}`; exactly one request per call even when `has_next` is true; cursor passed back is sent encoded and the window params still sent; `untilMs <= sinceMs` and a 367-day window refused before any request; a filter value with a newline refused at the schema; a reply without `costs` throws.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS + contract test. **Step 5:** commit `feat(cloudzero): read cost as the cost kit's rows`.

### Task 3: Budget, insight and recommendation reads

**Files:** Create `src/budget.ts`, `src/insight.ts`, `src/recommendation.ts` and a test each, plus `test/object-reads.test.ts`; modify `src/tools.ts`.

**Interfaces:**
- Produces `budget.ts`: `CloudzeroBudget = Budget & {id, viewId: string | null, monthlyLimits: {month: "YYYY-MM", amount: number | null}[], alerts: {percent: number, enabled: boolean}[], created: string | null, lastUpdated: string | null}`; `cloudzeroBudget(raw, nowMs): CloudzeroBudget | null`: `type` = `cost_type`, `period` = `granularity`, `limit` = `strictNumber(current.planned)` else this UTC month's planned amount else null, `actualSpend` = `strictNumber(current.actual)` else null, `unit`/`currency`/`forecastedSpend` null, `startDate`/`endDate` the current UTC month's first and last day when `current` is present, else null; months sorted ascending, `month` from the key's first 7 characters when they form a real `YYYY-MM`, else the entry is dropped and counted; alerts sorted by percent, `enabled` = value `"Y"`.
- Produces `insight.ts`: `CloudzeroInsight {id, title, status, effort, category, costImpact: number | null, link, created, lastUpdated}` (description cut at 2000 characters); `recommendation.ts`: `cloudzeroRecommendation(raw): Recommendation & {effort, workItem: string | null, costImpactLast30Days: number | null, realizedSavingsLast30Days: number | null}` with `saving = {amount: costImpactLast30Days, period: "month", currency: null}`, `provider` = first `cloud_provider`, `accountId` = first `account`, `service` = first `service`, `resource` = `resource_name ?? resource`, `type` = `recommendation_type_id`, `createdAt` = `created` as text.

Tools: `cloudzero_budget_list` (`expand=current`, `limit`, `cursor`), `cloudzero_budget_get` (`expand=current`), `cloudzero_insight_list` (`status[]`, `effort[]`, `limit`, `cursor`; description notes that from 2027-01-01 CloudZero reports anomalies as incidents, not insights), `cloudzero_insight_get`, `cloudzero_recommendation_list` (`status[]`, `limit` 1–1000 default 100 **always sent** — CloudZero's default is 60000 — `offset` 0–10,000,000, `cursor`; `nextCursor` from `pagination.cursor.next_cursor`), `cloudzero_recommendation_get`.

- [ ] **Step 1: Failing tests** for each mapper (an unreadable amount is null and a bad month key is dropped and counted; a recommendation without `recommendation_id` is null) and each tool's URL and answer shape; recommendation requests carry no `cloudzero-test-key` even when it is set; a 404 on each get names the object.
- [ ] **Steps 2–5:** FAIL → implement → PASS + contract test → commit `feat(cloudzero): read budgets, insights and recommendations`.

### Task 4: Budget writes

**Files:** Create `test/budget-writes.test.ts`; modify `src/budget.ts` (`budgetCreateBody`, `budgetUpdateBody(read, args)`, `budgetRefusal(args, kind)`), `src/tools.ts`, `nimbus.extension.json` (`hitlRequired: ["write", "delete"]`), `scripts/connector-write-scope.test.ts` (a `cloudzero` `WRITES` entry), `docs/standalone-launcher.md` (counts from the launcher test's failure).

Schemas: `monthlyLimits`: 1–60 of `{month: /^\d{4}-(0[1-9]|1[0-2])$/, amount: positive ≤ 1e12}`, unique months; `alerts`: 0–20 of `{percent: int 1–100, enabled: boolean}`, unique percents; `name` trimmed 1–255. Body amounts are `amount.toFixed(2)`; month keys `${month}-01T00:00:00+00:00`; alerts `{"80": "Y"}`.

- `cloudzero_budget_create {name, viewId, monthlyLimits, alerts?}`: refuses duplicate months or percents (`refuseBefore` and again in the handler); POST `/v2/budgets`; answers `{ok: true, budget}` (mapped; null if the reply holds no `budget`).
- `cloudzero_budget_update {budgetId, name?, viewId?, monthlyLimits?, alerts?}`: refuses when nothing is given ("give at least one of name, viewId, monthlyLimits or alerts"); reads the budget (404 → `no CloudZero budget <id>`), then PATCHes `name`/`view` as given and, for `monthlyLimits` / `alerts`, the **union** of the read map and the given entries (given wins) — so the result is the same whether CloudZero merges or replaces; never removes a month. Description says so, and that to stop an alert one sets `enabled: false`.
- `cloudzero_budget_delete {budgetId}`: reads first (unknown id refused, only the GET made), DELETE, answers `{ok: true, budgetId}`; a reply naming another id is an error.
- Every write sends `cloudzero-idempotency-key` (a UUID, different per call) and `Content-Type: application/json`.

- [ ] **Step 1: Failing tests:** bodies and URLs in gateway mode; the union case from Review Focus 2; duplicate month and percent refusals with exact messages in both modes; nothing-to-change refusal; unknown id → only a GET; idempotency key present, UUID-shaped, differing between two calls; with `CLOUDZERO_TEST_KEY` the writes carry the test header; standalone: writes listed only to an eliciting client, out-of-scope create (`view:v_2`) refused with `out of scope: view:v_2 is not in NIMBUS_MCP_CLOUDZERO_WRITE_SCOPE`, update pre-state `toMatchObject({id: "b_1", name: …})` via `approvedStandaloneWrite`.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS; then `bun test scripts/connector-write-scope.test.ts scripts/connector-tool-contract.test.ts standalone/src/launcher.test.ts scripts/connector-boot.test.ts` and fix the tables and counts from their failures. **Step 5:** `sync:tool-names`, all four audits, the full suite; commit `feat(cloudzero): create, update and delete budgets behind consent`.

### Task 5: Insight status and recommendation status writes

**Files:** Create `test/status-writes.test.ts`; modify `src/tools.ts`, `scripts/connector-write-scope.test.ts`.

- `cloudzero_insight_update {insightId, status}` (status the insight enum): reads the insight (404 refused), PATCHes `{status}` only, answers `{ok: true, insight}`. Description: changes the status for the whole organization; anomalies stop being insights on 2027-01-01.
- `cloudzero_recommendation_update {recommendationId, status, reason?}` (status the recommendation enum; `reason` ≤ 256, no control characters): refuses in test mode (Global Constraints) in `refuseBefore` and the handler; reads the recommendation (404 refused); PATCHes `/v2/optimize/recommendations` with `{recommendation_ids: [id], updates: {status}, reason?}`; the answer must hold `recommendation_ids` equal to `[id]`, else throws "CloudZero's reply did not confirm recommendation <id>"; answers `{ok: true, recommendationId, status}`. A 422 `{detail: [...]}` surfaces its first `msg`.

- [ ] **Step 1: Failing tests:** the two bodies and URLs; the test-mode refusal makes no request in gateway and standalone mode; the one-id check; reason with a newline refused at the schema; standalone scope terms `insight:i_1` and `recommendation:rec-1`; pre-states recorded.
- [ ] **Steps 2–5:** FAIL → implement → PASS + repo gates + full suite → commit `feat(cloudzero): set insight and recommendation status behind consent`.

### Task 6: Docs, sandbox and gates

**Files:** `connectors/cloudzero/README.md` (tools, env, scopes per tool, write scope, test mode, the 60-a-day limit, recipients never shown, the union rule, UNVERIFIED list), `test/sandbox.test.ts` (`runSandboxContractTests`; live reads gated on `CLOUDZERO_API_KEY`, one cost call at most; live writes gated on `CLOUDZERO_API_KEY` + `CLOUDZERO_TEST_KEY` + `CLOUDZERO_SANDBOX_VIEW_ID`, run in test mode: create, update with a new month, read back and assert the union, delete, assert gone — cleanup established before the id lookup, by name if needed), `docs/configuration.md` (scope kinds), the prose connector counts, `ROADMAP.md`, the spec's step 8 row.

- [ ] **Step 1:** Write the sandbox test; run `bun test connectors/cloudzero/test/sandbox.test.ts` → all skipped.
- [ ] **Step 2:** Docs. **Step 3:** biome, typecheck, four audits, full suite. **Step 4:** commits `test(cloudzero): …` and `docs(cloudzero): …`.
