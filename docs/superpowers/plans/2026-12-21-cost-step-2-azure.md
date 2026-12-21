# Cost step 2 — Azure cost reads and writes — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The existing `azure` connector reads Azure spend (Cost Management query), budgets and
Advisor cost recommendations in the cost kit's shapes, and writes budgets and Advisor recommendation
status (postpone, dismiss, reactivate) behind the consent gate.

**Architecture:** The new tools call the ARM REST API over HTTPS (owner, 2026-12-21: option A), not
the `az` CLI. One transport file, `connectors/azure/src/arm.ts`, gets a management-scope token and
sends one request per call with `redirect: "manual"` and a timeout on every method, refusing any 3xx,
and throws a typed `ArmError` that keeps the status and the retry-after seconds. (`createJsonSender` is not used:
it follows a same-origin redirect on GET, calls a POST read's redirect "a write", and drops the
response headers.) Pure converters, one per API family (`cost-query.ts`, `budgets.ts`,
`advisor.ts`), are tested on documentation-shaped replies. The 11 tools are registered by
`registerAzureCostTools` in `connectors/azure/src/cost-tools.ts`, which `registerAzureTools` calls
with its two registrars. The four existing `az` tools are unchanged.

**Tech Stack:** Bun, TypeScript strict, zod, `fetch`, Biome.

**Spec:** `docs/superpowers/specs/2026-12-20-cost-connectors-design.md` (step 2 row; Goals;
Anti-goals; Constraints).

**Reviewed:** Antigravity, twice on 2026-12-21; the findings of both passes are folded in below. Two
of the first pass were not taken: Advisor
has `properties.suppressionId` (singular) in the 2026-10-01 reference read for this plan, not
`suppressionIds`; and the `Tag` column name for a `TagKey` grouping could not be confirmed, so both
forms are read (Task 2) and the README marks it UNVERIFIED.

## Global Constraints

- CLAUDE.md non-negotiables: every mutating tool through `createWriteToolRegistrar`; credentials from
  `process.env` only; no `any`; LF; no backslashes in Bash heredocs (use Write/Edit).
- **The token.** When `AZURE_TENANT_ID`, `AZURE_CLIENT_ID` and `AZURE_CLIENT_SECRET` are all set
  (the gateway sets all three at spawn), the connector uses the OAuth 2.0 client-credentials grant:
  `POST https://login.microsoftonline.com/{tenant}/oauth2/v2.0/token`, form body, scope
  `https://management.azure.com/.default`, `redirect: "manual"`, any 3xx refused before the body is
  read; its lifetime is `expires_in` seconds. When one or two of the three are set, the call fails
  naming the missing ones (never a silent fall-back to another identity). When none is set, it runs
  `az account get-access-token --resource https://management.azure.com/ -o json` (no caller value in
  argv) and reads `accessToken`, with the lifetime from `expires_on` (epoch seconds) when it is a
  finite number, else the token is used for this call only. A cached token is reused until 60 s
  before it expires and dropped on a 401 from ARM. No token, secret or form body appears in a
  result, an error or a log; a token-endpoint error quotes only the OAuth `error` code.
- **Timeouts.** A token request is aborted after 60 s, an ARM request after 30 s, a Cost Management
  query after 120 s (the gateway's own token and query timeouts are 60 s and 120 s).
- **Hosts.** Requests go to `https://management.azure.com` and `https://login.microsoftonline.com`
  only; both are already in `nimbus.extension.json`. A 3xx is refused on every method. A `nextLink`
  is never fetched: its `$skiptoken` (read through `new URL(…).searchParams`, any case) becomes
  `nextCursor`, and the tool rebuilds its own URL.
- **Model-chosen path and query values.** An ARM scope, budget name or recommendation id is checked
  at the schema, segment by segment: no empty, `.` or `..` segment, no `\`, `?`, `#`, `%`,
  whitespace or control character, no host; each segment is `encodeURIComponent`-encoded. Every
  query string is built with `URLSearchParams`, so a cursor holding `&` cannot add a parameter.
- "A guessed number" is an anti-goal: a malformed amount is dropped and counted in `skipped`, never
  coerced; a missing currency is `null`, never assumed USD. A date is read with a pattern
  (`YYYYMMDD` number, `YYYY-MM-DD…` text), never a bare `Date.parse` of zone-less text, which reads
  local time.
- "A surprise bill" is an anti-goal: Cost Management's query quota is per tenant (12 QPU per 10 s,
  600 per hour; one QPU per month of data). Every query tool makes exactly one request per call,
  never retries or pages on its own, and states the quota in its description. A 429 is an error
  naming the retry-after seconds when the header holds a positive integer, else "later".
- Reply shapes come from the Microsoft REST reference (docs check below) and are marked UNVERIFIED
  in the README until a live tenant confirms them; the connector's sandbox test covers the reads.
- No new connector: the count pinned in `scripts/connector-gates.test.ts` does not change.
- After the tools exist: `bun run sync:tool-names`. Each new tool's registrar is checked by hand.
- `bun run check` must pass; where its lint step fails on the untracked `.claude/worktrees/`
  configs, run `bunx biome check --error-on-warnings connectors shared standalone scripts biome.json
  package.json tsconfig.json` and the remaining gates by hand, and say so.
- Ships its writes before the gateway's write rulings (owner, 2026-12-20).

## Docs check (2026-12-21)

Read from the Microsoft REST reference on 2026-12-21:

- **Cost Management query** (api-version `2026-06-01`): `POST
  https://management.azure.com/{scope}/providers/Microsoft.CostManagement/query`. Scopes:
  `/subscriptions/{id}`, `/subscriptions/{id}/resourceGroups/{rg}`,
  `/providers/Microsoft.Billing/billingAccounts/{id}` (and its departments, enrollmentAccounts,
  billingProfiles, invoiceSections, customers), `/providers/Microsoft.Management/managementGroups/{id}`.
  Body `{type, timeframe, timePeriod{from,to}, dataset{granularity, aggregation, grouping, filter}}`;
  `type` ∈ `Usage|ActualCost|AmortizedCost|FocusCost|…`; `timeframe` `Custom` with a `timePeriod`
  (the gateway sends `to` as `…T23:59:59Z`, inclusive); `granularity` `Daily|Monthly`; up to 2
  aggregations and up to 2 groupings, each `{type: Dimension|TagKey, name}`. Reply
  `properties.columns[{name,type}]`, `properties.rows[[…]]`, `properties.nextLink`; the gateway's
  client treats 204 as "no data". The gateway's `finops/azure-query-lines.ts` maps columns by NAME
  (Daily adds `UsageDate` as a number such as 20261103; the service adds `Currency`).
- **Budgets** (Microsoft.Consumption, api-version `2026-06-01`): `GET|PUT|DELETE
  {scope}/providers/Microsoft.Consumption/budgets/{name}`, `GET …/budgets` to list. Body
  `{eTag?, properties{amount, category: Cost, timeGrain, timePeriod{startDate,endDate?},
  notifications?, filter?}}`. `timeGrain` `Monthly|Quarterly|Annually` (Billing* only for some
  agreements); the start date is the first of a month, not before 2017-06-01, at most 12 months
  ahead; no end date means ten years. `notifications` is a MAP of up to five, keyed by a name the
  caller picks: `{enabled, operator (GreaterThan|GreaterThanOrEqualTo), threshold (percent, 0–1000),
  thresholdType (Actual|Forecasted), contactEmails, contactGroups, contactRoles, locale}`; at
  subscription and resource-group scope at least one email or action group, elsewhere at least one
  email, and action groups only at those two scopes. A PUT replaces the budget; the reply's `eTag`
  is the concurrency token. Reply adds `currentSpend{amount,unit}` and `forecastSpend{amount,unit}`.
- **Advisor recommendations** (api-version `2026-10-01`): `GET
  /subscriptions/{id}/providers/Microsoft.Advisor/recommendations` with `$filter=Category eq 'Cost'`,
  `$top`, `$skipToken`; `nextLink`. Get one: `GET
  {resourceUri}/providers/Microsoft.Advisor/recommendations/{recommendationId}`. Item `{id, name,
  properties{category, impact, impactedField, impactedValue, recommendationTypeId,
  recommendationStatus (New|Postponed|Dismissed|Completed), postponedUntilDateTime, lastUpdated,
  shortDescription{problem, solution}, resourceMetadata{resourceId}, learnMoreLink,
  extendedProperties, suppressionId}}`.
- **Advisor suppressions** (api-version `2026-10-01`): `PUT
  {resourceUri}/providers/Microsoft.Advisor/recommendations/{recommendationId}/suppressions/{name}`
  with `{properties{ttl}}`, `ttl` as `dd:hh:mm:ss` (the example postpones 7 days with
  `07:00:00:00`); `DELETE` the same path to reactivate; `GET
  /subscriptions/{id}/providers/Microsoft.Advisor/suppressions` lists them (paged).

Not confirmed by the docs, decided here (each marked UNVERIFIED in the README):
- A suppression with no `ttl` dismisses the recommendation until reactivated (the `az advisor
  recommendation disable` page: "If not specified, the recommendation is disabled forever").
- The saving of a cost recommendation is in `extendedProperties.savingsAmount` (monthly) and
  `savingsCurrency`, as strings; read through `strictNumber`, else `null`.
- A `TagKey` grouping's column may be named by the key or `Tag` (holding `key:value`); both are read.
- The suppression name is a fresh `crypto.randomUUID()`.

## Tools

| Tool | Kind | `mutates` | Scope target | `recoverable` / pre-state / `refuseBefore` |
| --- | --- | --- | --- | --- |
| `azure_cost_list` | read | | | |
| `azure_budget_list` | read | | | |
| `azure_budget_get` | read | | | |
| `azure_advisor_cost_recommendation_list` | read | | | |
| `azure_advisor_recommendation_get` | read | | | |
| `azure_budget_create` | write | `azure.budget.create` | `budget` = `<scope>/<name>` | true / none / the cross-field rules of Task 5 |
| `azure_budget_update` | write | `azure.budget.update` | `budget` = `<scope>/<name>` | true / the GET / "nothing to change" |
| `azure_budget_delete` | write | `azure.budget.delete` | `budget` = `<scope>/<name>` | false / the GET / none |
| `azure_advisor_recommendation_postpone` | write | `azure.advisor.recommendation.postpone` | `advisor-recommendation` = the id | true / the GET / none |
| `azure_advisor_recommendation_dismiss` | write | `azure.advisor.recommendation.dismiss` | `advisor-recommendation` | true / the GET / none |
| `azure_advisor_recommendation_reactivate` | write | `azure.advisor.recommendation.reactivate` | `advisor-recommendation` | true / the GET / none |

The budget's scope target carries its ARM scope because one service principal usually reaches many
subscriptions, and a budget name is unique only within its scope: `budget:monthly` must not also
allow production's `monthly`.

My calls (correct any): `reactivate` is added beyond the design's "dismiss / postpone", because it
is the only undo either has. `azure_budget_update` changes only the fields given: it GETs the
budget, copies only the writable properties (`category, amount, timeGrain, timePeriod, filter,
notifications`), merges, and PUTs with the read `eTag`, so a concurrent edit fails instead of being
overwritten. `scopeKinds` gains `budget` and `advisor-recommendation`.

## Review Focus

1. A scope, recommendation id or cursor carrying `..`, `.`, `\`, `?`, `#`, `%2F`, `//host`, a
   control character or `&api-version=1`: refused at the schema or encoded, so no request leaves its
   path and no prompt is shown for it — tests in Tasks 1 and 2.
2. A query row whose cost cell is `""`, `null` or `"NaN"`, a reply with no `Currency` column, a 204,
   or a Monthly date such as `"2026-11-01T00:00:00"` on a machine east of UTC: skipped and counted,
   `null`, empty, and `2026-11-01` — tests in Task 2.
3. The token step failing (bad secret, a redirect from the login host, `az` not logged in, one env
   var missing): the error names the cause and holds no secret, token or form body — Task 1.
4. A budget update racing another edit: the PUT carries the read `eTag`; a 412 is reported as
   "changed since read", not retried — Task 5.
5. Reactivate when a suppression id differs in case from the recommendation's id, sits on page two,
   or one of two DELETEs fails: found, found, and reported as partial — Task 6.

---

### Task 1: The ARM transport and the path guards

**Files:**
- Create: `connectors/azure/src/arm.ts`, `connectors/azure/src/arm-paths.ts`
- Test: `connectors/azure/test/arm.test.ts`, `connectors/azure/test/arm-paths.test.ts`

**Interfaces:**
- Produces: `class ArmError extends Error { status: number; retryAfterSeconds: number | null }`;
  `type ArmFetch = (url: string, init: RequestInit) => Promise<Response>`;
  `armClient(deps?: { fetch?: ArmFetch; azToken?: () => Promise<unknown>; env?: () => Record<string, string | undefined>; now?: () => number }): (method: "GET" | "PUT" | "POST" | "DELETE", path: string, query: Record<string, string>, body?: unknown, opts?: { headers?: Record<string, string>; timeoutMs?: number }) => Promise<{ status: number; body: unknown }>`
  (`query` always includes `api-version`; a 204, or any 2xx with an empty or non-JSON body, resolves
  `body: null`, never a throw after an applied write; `path` must start with `/` and the built URL's
  origin must equal `ARM_BASE`, else it throws before any request; the env is read at call time and
  a whitespace-only value counts as unset); `ARM_BASE = "https://management.azure.com"`;
  `skipTokenOf(nextLink: unknown): string | null`.
- Produces (arm-paths.ts): zod string schemas `armScope` (the scope forms of the docs check,
  normalised without a trailing `/`), `subscriptionId` (a GUID), `budgetName`
  (`^[A-Za-z0-9._-]{1,63}$`, not `.` or `..`), `recommendationArmId` (a string; both
  `/subscriptions/{guid}/providers/Microsoft.Advisor/recommendations/{name}` and the same under a
  resource), `actionGroupId` (`/subscriptions/{guid}/resourceGroups/{rg}/providers/microsoft.insights/actionGroups/{name}`,
  any case), `firstOfMonth` (a real calendar date `YYYY-MM-01`) and `isoDay` (a real `YYYY-MM-DD`);
  `parseRecommendationArmId(id: string): { subscriptionId; resourceUri; recommendationName }`
  (`resourceUri` is `/subscriptions/{guid}` for a subscription-level one); `isSafeArmSegment(s:
  string): boolean`; `encodedPath(scope: string, ...segments: string[]): string`, which splits the
  scope on `/` and encodes each part, never turning `/` into `%2F`; and `armDay(value: unknown):
  string | null`, the pattern-based day reader (`YYYYMMDD` number or text, `YYYY-MM-DD…` text) every
  converter uses instead of `utcDay`.

- [ ] **Step 1: Write the failing tests.** `arm-paths.test.ts`: each documented scope form passes;
  `/subscriptions/x/../y`, `/subscriptions/{guid}/./x`, `…\x`, `…?a`, `…#`, `…%2F…`, `//evil.example/x`,
  `https://management.azure.com/subscriptions/{guid}`, an empty segment, a space and a control
  character are refused with a message naming the field. `arm.test.ts`, with a fake fetch: with the
  three env vars set, the first call POSTs a form body to
  `https://login.microsoftonline.com/{tenant}/oauth2/v2.0/token` with `redirect: "manual"` and
  `scope=https%3A%2F%2Fmanagement.azure.com%2F.default`, then sends `Authorization: Bearer <token>`
  to `ARM_BASE + path + "?" + URLSearchParams`; a second call within `expires_in` reuses the token;
  an expired one does not; a 401 from ARM drops it; with one or two env vars set the call fails
  naming the missing ones and calls neither fetch nor `az`; with none, the injected `azToken` is
  used and `expires_on` read; a 302 or 307 from the login host and a 302 from ARM (GET and POST) are
  refused; a token reply of 401 throws an error containing the OAuth `error` code when it matches
  `^[A-Za-z0-9_.-]{1,64}$` (else only the status) and neither the secret, the form body nor the
  reply text; a stalled token or ARM request is aborted at its timeout; a 429 reads, in order,
  `x-ms-ratelimit-microsoft.costmanagement-qpu-retry-after`, `…-entity-retry-after`,
  `…-tenant-retry-after` and `retry-after`, taking the first positive integer (`12` gives
  `retryAfterSeconds: 12`, `x` or none gives `null`); a DELETE answered 200 with an empty body
  resolves `body: null`; a path `evil.example/x` (no leading `/`) throws before any request;
  `skipTokenOf` reads `$skiptoken` or `$skipToken` and returns `null` for no link or a link that is
  not a URL. `parseRecommendationArmId` splits both id forms.
- [ ] **Step 2: Run them and watch them fail** (`bun test connectors/azure/test/arm`): module not
  found.
- [ ] **Step 3: Implement.** The default `azToken` runs `az account get-access-token --resource
  https://management.azure.com/ -o json` through `runCliJsonThrowing`. A tenant id is checked
  against `^[0-9a-fA-F-]{36}$|^[A-Za-z0-9.-]+$` and not `.`/`..` (the gateway's
  `isValidAzureTenant`). Error text: `Azure <METHOD> <path> <status>: <snippet of at most 400>`.
- [ ] **Step 4: Run them and watch them pass.**
- [ ] **Step 5: Commit** `feat(azure): an ARM transport with a management token from the environment or az`.

### Task 2: Spend as cost rows (`azure_cost_list`)

**Files:**
- Create: `connectors/azure/src/cost-query.ts`, `connectors/azure/src/cost-tools.ts`
- Modify: `connectors/azure/src/tools.ts` (call `registerAzureCostTools(reg, registerWriteTool)`;
  add `budget` and `advisor-recommendation` to `scopeKinds`)
- Test: `connectors/azure/test/cost-query.test.ts`, `connectors/azure/test/cost-tools.test.ts`

**Interfaces:**
- Produces: `queryBody(args): unknown`; `queryRows(reply: unknown, groupBy: readonly {type, name}[]): CostListPage<CostRow>`;
  `registerAzureCostTools(reg, registerWriteTool, deps = { arm: armClient(), now: Date.now })`.

- [ ] **Step 1: Write the failing tests.** On the docs' reply shape: columns found by name in any
  order; `UsageDate` 20261103 → `2026-11-03`; a Monthly `BillingMonth` `"2026-11-01T00:00:00"` →
  `2026-11-01` (read by `armDay`, whose test sets `TZ` east of UTC and restores it in `finally`;
  `TZ` has no effect on Windows, where the pattern alone is what the test proves); `Currency` → `currency`; a `Dimension` group → `{name, value}`;
  a `TagKey` group named `tag:<key>`, read from a column named by the key or from `Tag` holding
  `key:value`, with an empty value `null`; a cost cell `""`, `null` or `"NaN"` is skipped and
  counted; no `Currency` column gives `currency: null`; a 204 gives an empty page. The tool:
  `sinceMs`/`untilMs` through `costWindow(…, { defaultDays: 30, maxDays: 365 })`, sent as
  `<from>T00:00:00Z` and an inclusive `<to>T23:59:59Z`; `type` `ActualCost|AmortizedCost`;
  `granularity` `Daily|Monthly`; at most two `groupBy`; a cursor `x&api-version=1` is sent as one
  encoded `$skiptoken`; the reply's `nextLink` becomes `nextCursor`; exactly one POST per call; a
  429 error names the seconds, or "later".
- [ ] **Step 2: Run and watch them fail.**
- [ ] **Step 3: Implement**, mapping columns by name as `finops/azure-query-lines.ts` does (read it,
  including its `usageDay`). Description: "… Each call is one Cost Management query, which counts
  against the tenant's quota (12 per 10 seconds, 600 per hour); the tool never pages on its own:
  pass `nextCursor` back."
- [ ] **Step 4: Run and watch them pass.**
- [ ] **Step 5: Commit** `feat(azure): Cost Management spend as the cost kit's rows`.

### Task 3: Budget reads

**Files:** Create `connectors/azure/src/budgets.ts`; modify `cost-tools.ts`; test
`connectors/azure/test/budgets.test.ts`.

**Interfaces:** Produces `toBudget(raw: unknown): Budget | null`,
`budgetPage(reply: unknown): CostListPage<Budget>`, `etagOf(raw: unknown): string | null` and
`writableProperties(raw: unknown): Record<string, unknown>` for Task 5.

- [ ] **Step 1: Failing tests.** The docs' sample → `{name, type: "Cost", period: "Monthly", limit:
  100.65, unit: "USD" (currentSpend.unit, else forecastSpend.unit, else null), currency (that unit
  when three letters, `null` for a category other than Cost), actualSpend: 80.89, forecastedSpend:
  null, startDate: "2017-10-01", endDate: "2018-10-31"}` (dates through `armDay`); an amount that is not a finite number →
  `limit: null`; a list item with no name is skipped and counted; `azure_budget_list` (scope,
  cursor) GETs `{scope}/providers/Microsoft.Consumption/budgets` with the cursor as `$skiptoken`;
  `azure_budget_get` (scope, name) GETs `…/budgets/{name}`; a 404 says the budget was not found in
  that scope.
- [ ] **Steps 2–4:** fail, implement, pass.
- [ ] **Step 5: Commit** `feat(azure): budget reads in the cost kit's shape`.

### Task 4: Advisor cost recommendation reads

**Files:** Create `connectors/azure/src/advisor.ts`; modify `cost-tools.ts`; test
`connectors/azure/test/advisor.test.ts`.

**Interfaces:** Produces `toRecommendation(raw: unknown): Recommendation | null`.

- [ ] **Step 1: Failing tests.** An item → `{id: <ARM id>, provider: "azure", accountId: <subscription
  from the id>, service: impactedField, resource: resourceMetadata.resourceId, description:
  shortDescription.problem, type: recommendationTypeId, category, saving: {amount: savingsAmount,
  period: "month", currency: savingsCurrency}, resourcesAffected: null, createdAt: lastUpdated,
  documentationUrl: learnMoreLink, status: recommendationStatus}`; a non-numeric `savingsAmount` →
  `amount: null`; a subscription-level recommendation id is accepted; `azure_advisor_cost_recommendation_list` sends `$filter=Category eq 'Cost'`, `$top`
  (1–100, default 50) and the cursor as `$skipToken`, all through `URLSearchParams`;
  `azure_advisor_recommendation_get` takes the full ARM id, refuses one that is not an Advisor
  recommendation id, GETs `{resourceUri}/providers/Microsoft.Advisor/recommendations/{name}`, and a
  404 says the recommendation was not found.
- [ ] **Steps 2–4:** fail, implement, pass.
- [ ] **Step 5: Commit** `feat(azure): Advisor cost recommendations in the cost kit's shape`.

### Task 5: Budget writes

**Files:** modify `cost-tools.ts`, `budgets.ts`; test in `connectors/azure/test/cost-tools.test.ts`.

- [ ] **Step 1: Failing tests.** `azure_budget_create` (scope, name, amount > 0, timeGrain
  `Monthly|Quarterly|Annually`, startDate `YYYY-MM-01`, optional endDate, 1–5 alerts of `{threshold
  0–1000, thresholdType, operator, contactEmails (≤ 50, emails), contactGroups (action group ARM
  ids, `actionGroupId`)}`) PUTs `{properties{category: "Cost", …, timePeriod: {startDate:
  "<day>T00:00:00Z", …}, notifications: {<key>: …}}}`, the alerts turned into a map keyed
  `<thresholdType>_<operator>_<threshold>`. One validator, `budgetRefusal(args, kind)`, holds every
  cross-field rule and is called by BOTH `refuseBefore` (standalone, before the prompt) and the
  handler (gateway mode never calls `refuseBefore`; consent-kit.ts says so), as the AWS budget
  writes do: a startDate before 2017-06-01, an endDate not after startDate, two alerts with the same
  key, an alert with neither an email nor an action group, an action group outside subscription or
  resource-group scope. A test calls each handler directly (the gateway path) with each bad input and
  sees the same refusal. `azure_budget_update` (scope, name, any of amount, timeGrain, endDate,
  alerts) runs the same alert rules and refuses "nothing to change", then GETs, keeps only the
  writable properties, merges, and PUTs with the read `eTag`; a 412 becomes "the budget changed
  since it was read; read it again"; a budget with no `eTag` is PUT without one; a 404 says not
  found. `azure_budget_delete` sends `DELETE`. Each write registers through `registerWriteTool` with
  the row of the Tools table; standalone with `NIMBUS_MCP_AZURE_WRITE_SCOPE=budget:<other scope>/monthly`
  each is refused.
- [ ] **Steps 2–4:** fail, implement, pass.
- [ ] **Step 5: Commit** `feat(azure): budget create, update and delete behind consent`.

### Task 6: Advisor recommendation status writes

**Files:** modify `cost-tools.ts`; test in `cost-tools.test.ts`.

- [ ] **Step 1: Failing tests.** `azure_advisor_recommendation_postpone` (id, days 1–90) PUTs a
  suppression named by a fresh UUID with `ttl` `DD:00:00:00` (`07:00:00:00` for 7);
  `azure_advisor_recommendation_dismiss` (id) PUTs one with no `ttl`;
  `azure_advisor_recommendation_reactivate` (id) lists
  `/subscriptions/{sub}/providers/Microsoft.Advisor/suppressions`, following `$skipToken` for at
  most 10 pages and stopping on a repeated token, picks each whose id is the recommendation's id +
  `/suppressions/<one safe segment>` compared case-insensitively, DELETEs `{resourceUri}/…/recommendations/{name}/suppressions/{suppression}`
  built from the validated parts with only the suppression's last segment taken from the reply
  (checked by the segment rule and encoded), returns `{reactivated: n, failed: [...]}` (a failed
  DELETE is listed, not thrown, after the others are tried), and reports `n = 0` as "no postpone or
  dismissal found" without a DELETE; when the 10th page still had a `nextLink` the result carries
  `truncated: true`, and `n = 0` with `truncated` says the list was not read to its end rather than
  "none found". Scope target `{kind: "advisor-recommendation", value: id}`.
- [ ] **Steps 2–4:** fail, implement, pass.
- [ ] **Step 5: Commit** `feat(azure): postpone, dismiss and reactivate Advisor recommendations behind consent`.

### Task 7: Names, the repo gates, docs and sandbox

- [ ] `bun run sync:tool-names`; check by hand that each of the six writes is registered through
  `registerWriteTool` and each read through `reg`.
- [ ] `scripts/connector-write-scope.test.ts`: add the six writes to `WRITES.azure` with their
  `mutates`, each with arguments its `refuseBefore` passes (a full `alerts` list on create, an
  `amount` on update), so the scope check is what refuses it.
- [ ] `scripts/connector-tool-contract.test.ts`: add an `azure` entry to `ARG_OVERRIDES` with values
  the new schemas accept (a subscription scope, a GUID, a budget name, an Advisor recommendation id,
  a first-of-month date, an `amount` and a one-element `alerts` list: `fixtureFor` cannot build an
  object inside an array). The test already stubs `fetch`.
- [ ] `scripts/cli-argument-guards.test.ts`: `azure` is pinned as a spawning connector, and every
  one of its tools is expected to spawn. Add the azure seeds to `SWEEP_SEED` (scope, subscription
  id, recommendation id, dates, amount, alerts), set `AZURE_TENANT_ID`, `AZURE_CLIENT_ID` and
  `AZURE_CLIENT_SECRET` to `undefined` in `CALL_ENV`, and teach the sweep the HTTPS tools: a
  connector may list tools that spawn only for the token (or not at all) as non-CLI, and the test
  still proves no hostile value reaches `az` argv from any tool. Do not weaken the check for the
  four `az` tools.
- [ ] `connectors/azure/README.md`: the auth order (service principal from the environment, else
  `az login`; a partial set is an error), the required roles (Cost Management Reader; Cost
  Management Contributor or Contributor for budgets; Advisor Contributor for suppressions), the
  quota note, each tool, and the UNVERIFIED shapes. `connectors/azure/nimbus.extension.json`:
  description no longer "Azure CLI connector" only. `ROADMAP.md`'s cost row. Other `docs/` pages
  that list the azure tools or the cost tools, found by grep.
- [ ] `connectors/azure/test/sandbox.test.ts`: the five reads against a live tenant, gated on the
  env vars like the existing sandbox tests.
- [ ] `bun run check` (or its parts by hand, said so).
- [ ] Commit `docs(azure): the cost tools, their auth and their limits`.
