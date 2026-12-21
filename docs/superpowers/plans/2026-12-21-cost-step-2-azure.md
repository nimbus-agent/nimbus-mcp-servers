# Cost step 2 — Azure cost reads and writes — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The existing `azure` connector reads Azure spend (Cost Management query), budgets and
Advisor cost recommendations in the cost kit's shapes, and writes budgets and Advisor recommendation
status (postpone, dismiss, reactivate) behind the consent gate.

**Architecture:** The new tools call the ARM REST API over HTTPS (owner, 2026-12-21: option A), not
the `az` CLI. One transport file, `connectors/azure/src/arm.ts`, gets a management-scope token and
sends one request per call through `createJsonSender` (a 3xx is refused, never followed). Pure
converters, one per API family (`cost-query.ts`, `budgets.ts`, `advisor.ts`), are tested on
documentation-shaped replies. The 11 tools are registered by `registerAzureCostTools` in
`connectors/azure/src/cost-tools.ts`, which `registerAzureTools` calls with its two registrars. The
four existing `az` tools are unchanged.

**Tech Stack:** Bun, TypeScript strict, zod, `fetch` through `shared/env-json-api.ts`, Biome.

**Spec:** `docs/superpowers/specs/2026-12-20-cost-connectors-design.md` (step 2 row; Goals;
Anti-goals; Constraints).

## Global Constraints

- CLAUDE.md non-negotiables: every mutating tool through `createWriteToolRegistrar`; credentials from
  `process.env` only; no `any`; LF; no backslashes in Bash heredocs (use Write/Edit).
- **The token.** When `AZURE_TENANT_ID`, `AZURE_CLIENT_ID` and `AZURE_CLIENT_SECRET` are all set
  (the gateway sets all three at spawn), the connector uses the OAuth 2.0 client-credentials grant:
  `POST https://login.microsoftonline.com/{tenant}/oauth2/v2.0/token`, form body, scope
  `https://management.azure.com/.default`. Otherwise it runs `az account get-access-token
  --resource https://management.azure.com/ -o json` (no caller value in argv) and reads
  `accessToken` and `expiresOn`. The token lives in memory, is reused until 60 s before it expires,
  and never appears in a result, an error or a log. The secret never reaches argv.
- **Hosts.** Requests go to `https://management.azure.com` and `https://login.microsoftonline.com`
  only; both are already in `nimbus.extension.json`. A 3xx is refused. A `nextLink` is never
  fetched: the tool returns its `$skiptoken` as `nextCursor` and rebuilds the URL itself.
- **Model-chosen path values.** An ARM scope, budget name or recommendation id is checked against a
  strict pattern at the schema (`..`, `?`, `#`, `%`, `/` where a segment is expected, and any host
  are refused), and each segment is `encodeURIComponent`-encoded, so the consent prompt is never
  shown for a value that could leave its path.
- "A guessed number" is an anti-goal: a malformed amount is dropped and counted in `skipped`, never
  coerced; a missing currency is `null`, never assumed USD.
- "A surprise bill" is an anti-goal: Cost Management's query quota is per tenant (12 QPU per 10 s,
  600 per hour; one QPU per month of data). Every query tool makes exactly one request per call,
  never retries or pages on its own, and states the quota in its description. A 429 is an error
  naming the retry-after header's seconds.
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
  `type` ∈ `Usage|ActualCost|AmortizedCost|FocusCost|…`; `timeframe` `Custom` with a `timePeriod`;
  `granularity` `Daily|Monthly`; up to 2 aggregations and up to 2 groupings, each `{type:
  Dimension|TagKey, name}`. Reply `properties.columns[{name,type}]`, `properties.rows[[…]]`,
  `properties.nextLink`. The gateway's `finops/azure-query-lines.ts` maps columns by NAME (Daily adds
  `UsageDate` as a number such as 20261103; the service adds `Currency`); this plan does the same.
- **Budgets** (Microsoft.Consumption, api-version `2026-06-01`): `GET|PUT|DELETE
  {scope}/providers/Microsoft.Consumption/budgets/{name}`, `GET …/budgets` to list. Body
  `{eTag?, properties{amount, category: Cost, timeGrain, timePeriod{startDate,endDate?},
  notifications?, filter?}}`. `timeGrain` `Monthly|Quarterly|Annually` (Billing* only for some
  agreements); the start date is the first of a month, not before 2017-06-01, at most 12 months
  ahead; no end date means ten years. Up to five notifications `{enabled, operator
  (GreaterThan|GreaterThanOrEqualTo), threshold (percent, 0–1000), thresholdType
  (Actual|Forecasted), contactEmails, contactGroups, contactRoles, locale}`; at subscription and
  resource-group scope at least one email or action group, elsewhere at least one email. A PUT
  replaces the budget; the reply's `eTag` is the concurrency token. Reply adds
  `currentSpend{amount,unit}` and `forecastSpend{amount,unit}`.
- **Advisor recommendations** (api-version `2026-10-01`): `GET
  /subscriptions/{id}/providers/Microsoft.Advisor/recommendations?$filter=Category eq 'Cost'&$top=&$skipToken=`;
  `nextLink`. Get one: `GET {resourceUri}/providers/Microsoft.Advisor/recommendations/{recommendationId}`.
  Item `{id, name, properties{category, impact, impactedField, impactedValue, recommendationStatus
  (New|Postponed|Dismissed|Completed), postponedUntilDateTime, lastUpdated, shortDescription{problem,
  solution}, resourceMetadata{resourceId}, learnMoreLink, extendedProperties, suppressionId}}`.
- **Advisor suppressions** (api-version `2026-10-01`): `PUT
  {resourceUri}/providers/Microsoft.Advisor/recommendations/{recommendationId}/suppressions/{name}`
  with `{properties{ttl}}`, `ttl` as `dd:hh:mm:ss` (the example postpones 7 days with
  `07:00:00:00`); `DELETE` the same path to reactivate; `GET
  /subscriptions/{id}/providers/Microsoft.Advisor/suppressions` lists them.

Not confirmed by the docs, decided here (each marked UNVERIFIED in the README):
- A suppression with no `ttl` dismisses the recommendation until reactivated (the `az advisor
  recommendation disable` page: "If not specified, the recommendation is disabled forever").
- The saving of a cost recommendation is in `extendedProperties.savingsAmount` (monthly),
  `annualSavingsAmount` and `savingsCurrency`, as strings; read through `strictNumber`, else `null`.
- The suppression name is a fresh `crypto.randomUUID()`; reactivation deletes every suppression the
  subscription's list holds for that recommendation's id.

## Tools

| Tool | Kind | `mutates` / scope kind |
| --- | --- | --- |
| `azure_cost_list` | read | |
| `azure_budget_list` | read | |
| `azure_budget_get` | read | |
| `azure_advisor_cost_recommendation_list` | read | |
| `azure_advisor_recommendation_get` | read | |
| `azure_budget_create` | write | `azure.budget.create` / `budget` (the name) |
| `azure_budget_update` | write | `azure.budget.update` / `budget` |
| `azure_budget_delete` | write | `azure.budget.delete` / `budget` |
| `azure_advisor_recommendation_postpone` | write | `azure.advisor.recommendation.postpone` / `advisor-recommendation` (the id) |
| `azure_advisor_recommendation_dismiss` | write | `azure.advisor.recommendation.dismiss` / `advisor-recommendation` |
| `azure_advisor_recommendation_reactivate` | write | `azure.advisor.recommendation.reactivate` / `advisor-recommendation` |

My calls (correct any): `reactivate` is added beyond the design's "dismiss / postpone", because it
is the only undo either has and it is still a recommendation-status write. `azure_budget_update`
changes only the fields given: it GETs the budget, merges, and PUTs with the read `eTag`, so a
concurrent edit fails instead of being overwritten. `scopeKinds` gains `budget` and
`advisor-recommendation`, as the AWS cost writes added `budget`.

## Review Focus

1. A scope or recommendation id carrying `..`, `?`, `#`, `%2F`, `//host` or a trailing segment:
   refused by the schema, so no request and no prompt — tests in Task 1 and Task 4.
2. A query row whose cost cell is `""`, `null` or `"NaN"`, or a reply with no `Currency` column:
   the row is skipped and counted, the currency is `null`, never 0 or USD — test in Task 2.
3. The token step failing (bad secret, `az` not logged in): the error names the cause and holds no
   secret, token or form body — test in Task 1.
4. A `nextLink` pointing at another host or path: never fetched; only its `$skiptoken` is returned,
   and a cursor is only ever placed in the tool's own URL — test in Task 2.
5. A budget update racing another edit: the PUT carries the read `eTag`, and a 412 is reported as
   "changed since read", not retried — test in Task 5.

---

### Task 1: The ARM transport and the path guards

**Files:**
- Create: `connectors/azure/src/arm.ts`, `connectors/azure/src/arm-paths.ts`
- Test: `connectors/azure/test/arm.test.ts`, `connectors/azure/test/arm-paths.test.ts`

**Interfaces:**
- Produces: `armSender(deps?: { fetch?: JsonFetch; azToken?: () => Promise<unknown>; now?: () => number }): (method: "GET" | "PUT" | "POST" | "DELETE", path: string, body?: unknown, headers?: Record<string, string>) => Promise<unknown>`
  (`path` starts with `/` and carries its own `api-version`); `ARM_BASE = "https://management.azure.com"`;
  `skipTokenOf(nextLink: unknown): string | null`.
- Produces (arm-paths.ts): zod schemas `armScope` (the scope forms of the docs check, returned
  without a trailing `/`), `subscriptionId` (a GUID), `budgetName` (`^[A-Za-z0-9_-]{1,63}$`),
  `recommendationArmId` (`/subscriptions/{guid}/…/providers/Microsoft.Advisor/recommendations/{name}`,
  parsed into `{ resourceUri, recommendationName }`), and `encodedPath(...segments)`.

- [ ] **Step 1: Write the failing tests.** `arm-paths.test.ts`: each documented scope form passes;
  `/subscriptions/x/../y`, `/subscriptions/{guid}?a`, `…#`, `…%2F…`, `//evil.example/x`,
  `https://management.azure.com/subscriptions/{guid}`, an empty segment and a trailing `/` with
  more are refused with a message naming the field. `arm.test.ts`, with a fake fetch: with the
  three env vars set, the first call POSTs a form body to
  `https://login.microsoftonline.com/{tenant}/oauth2/v2.0/token` with
  `scope=https%3A%2F%2Fmanagement.azure.com%2F.default`, then sends `Authorization: Bearer <token>`
  to `ARM_BASE + path`; a second call within the token's life does not ask for a token again; an
  expired one does; without the env vars the injected `azToken` is used and its `accessToken` read;
  a token reply of 401 throws an error that contains neither the secret nor the form body; a 302
  from ARM is refused; `skipTokenOf` returns the `$skiptoken` (any case) of a nextLink and `null`
  for no link.
- [ ] **Step 2: Run them and watch them fail** (`bun test connectors/azure/test/arm`): module not
  found.
- [ ] **Step 3: Implement.** `arm.ts` builds one `createJsonSender({ base: ARM_BASE, label: "Azure",
  headers, fetch })` per call with the cached token; the default `azToken` runs `az account
  get-access-token --resource https://management.azure.com/ -o json` through `runCliJsonThrowing`.
  A tenant id is checked against `^[0-9a-fA-F-]{36}$|^[A-Za-z0-9.-]+$` and not `.`/`..` (the
  gateway's `isValidAzureTenant`).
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
  `registerAzureCostTools(reg, registerWriteTool, send = armSender())`.

- [ ] **Step 1: Write the failing tests.** On the docs' reply shape: columns found by name in any
  order; `UsageDate` 20261103 → `2026-11-03`; a Monthly `BillingMonth` text → its first day;
  `Currency` → `currency`; a grouping column → `{name, value}` with a `TagKey` group named
  `tag:<key>` and an empty value `null`; a cost cell `""`, `null` or `"NaN"` is skipped and counted;
  no `Currency` column gives `currency: null`. The tool: `start`/`end` through `costWindow`;
  `type` `ActualCost|AmortizedCost`; `granularity` `Daily|Monthly`; at most two `groupBy`; a
  `cursor` is sent as `&$skiptoken=` on the tool's own URL; the reply's `nextLink` becomes
  `nextCursor` via `skipTokenOf`; exactly one POST per call; a 429 error names the
  `x-ms-ratelimit-microsoft.costmanagement-qpu-retry-after` seconds.
- [ ] **Step 2: Run and watch them fail.**
- [ ] **Step 3: Implement**, mapping columns by name as `finops/azure-query-lines.ts` does (read it).
  Description: "… Each call is one Cost Management query, which counts against the tenant's quota
  (12 per 10 seconds, 600 per hour); the tool never pages on its own: pass `nextCursor` back."
- [ ] **Step 4: Run and watch them pass.**
- [ ] **Step 5: Commit** `feat(azure): Cost Management spend as the cost kit's rows`.

### Task 3: Budget reads

**Files:** Create `connectors/azure/src/budgets.ts`; modify `cost-tools.ts`; test
`connectors/azure/test/budgets.test.ts`.

**Interfaces:** Produces `toBudget(raw: unknown): Budget | null` and
`budgetPage(reply: unknown): CostListPage<Budget>`, plus `etagOf(raw: unknown): string | null` for Task 5.

- [ ] **Step 1: Failing tests.** The docs' sample → `{name, type: "Cost", period: "Monthly", limit:
  100.65, unit: "USD" (from currentSpend.unit, else null), currency, actualSpend: 80.89,
  forecastedSpend: null, startDate: "2017-10-01", endDate: "2018-10-31"}`; an amount that is not a
  finite number → `limit: null`; a list item with no name is skipped and counted; the tools
  `azure_budget_list` (scope, cursor) and `azure_budget_get` (scope, name) send `GET` to
  `{scope}/providers/Microsoft.Consumption/budgets[/{name}]?api-version=2026-06-01`.
- [ ] **Steps 2–4:** fail, implement, pass.
- [ ] **Step 5: Commit** `feat(azure): budget reads in the cost kit's shape`.

### Task 4: Advisor cost recommendation reads

**Files:** Create `connectors/azure/src/advisor.ts`; modify `cost-tools.ts`; test
`connectors/azure/test/advisor.test.ts`.

**Interfaces:** Produces `toRecommendation(raw: unknown): Recommendation | null`.

- [ ] **Step 1: Failing tests.** An item → `{id: <ARM id>, provider: "azure", accountId: <subscription
  from the id>, service: impactedField, resource: resourceMetadata.resourceId, description:
  shortDescription.problem, type: name of the recommendation type or null, category, saving:
  {amount: savingsAmount, period: "month", currency: savingsCurrency}, resourcesAffected: null,
  createdAt: lastUpdated, documentationUrl: learnMoreLink, status: recommendationStatus}`; a
  non-numeric `savingsAmount` → `amount: null`; `azure_advisor_cost_recommendation_list` sends
  `$filter=Category eq 'Cost'` (encoded), `$top` (1–100, default 50) and the cursor as `$skipToken`;
  `azure_advisor_recommendation_get` takes the full ARM id, refuses one that is not an Advisor
  recommendation id, and GETs `{resourceUri}/providers/Microsoft.Advisor/recommendations/{name}`.
- [ ] **Steps 2–4:** fail, implement, pass.
- [ ] **Step 5: Commit** `feat(azure): Advisor cost recommendations in the cost kit's shape`.

### Task 5: Budget writes

**Files:** modify `cost-tools.ts`; test in `connectors/azure/test/cost-tools.test.ts`.

- [ ] **Step 1: Failing tests.** `azure_budget_create` (scope, name, amount > 0, timeGrain
  `Monthly|Quarterly|Annually`, startDate `YYYY-MM-01`, optional endDate, 1–5 notifications of
  `{threshold 0–1000, thresholdType, operator, contactEmails (≤ 50, emails), contactGroups (action
  group ARM ids)}`) PUTs `{properties{category: "Cost", …}}` and refuses a startDate not on the
  first of a month before any request. `azure_budget_update` (scope, name, any of amount,
  timeGrain, endDate, notifications) GETs, merges only the given fields, and PUTs with the read
  `eTag`; a 412 reply becomes "the budget changed since it was read; read it again"; a budget with
  no `eTag` is PUT without one. `azure_budget_delete` sends `DELETE`. Every write registers through
  `registerWriteTool` with the `mutates` of the Tools table and `scopeTargetOf` `{kind: "budget",
  value: name}`; standalone with `NIMBUS_MCP_AZURE_WRITE_SCOPE=budget:other` each is refused.
- [ ] **Steps 2–4:** fail, implement, pass.
- [ ] **Step 5: Commit** `feat(azure): budget create, update and delete behind consent`.

### Task 6: Advisor recommendation status writes

**Files:** modify `cost-tools.ts`; test in `cost-tools.test.ts`.

- [ ] **Step 1: Failing tests.** `azure_advisor_recommendation_postpone` (id, days 1–90) PUTs a
  suppression named by a fresh UUID with `ttl` `DD:00:00:00` (`07:00:00:00` for 7);
  `azure_advisor_recommendation_dismiss` (id) PUTs one with no `ttl`;
  `azure_advisor_recommendation_reactivate` (id) lists
  `/subscriptions/{sub}/providers/Microsoft.Advisor/suppressions`, deletes each whose id starts with
  the recommendation's id + `/suppressions/`, returns `{reactivated: n}`, and reports `n = 0` as
  "no postpone or dismissal found" without a DELETE. Scope target `{kind: "advisor-recommendation",
  value: id}`.
- [ ] **Steps 2–4:** fail, implement, pass.
- [ ] **Step 5: Commit** `feat(azure): postpone, dismiss and reactivate Advisor recommendations behind consent`.

### Task 7: Names, docs, sandbox and the gates

- [ ] `bun run sync:tool-names`; check by hand that each of the six writes is registered through
  `registerWriteTool` and each read through `reg`.
- [ ] `connectors/azure/README.md`: the auth order (service principal from the environment, else
  `az login`), the required roles (Cost Management Reader; Contributor or Cost Management
  Contributor for budgets; Advisor Contributor for suppressions), the quota note, each tool, and the
  UNVERIFIED shapes. `docs/` pages that list the azure tools or the cost tools, found by grep.
- [ ] `connectors/azure/test/sandbox.test.ts`: the five reads against a live tenant, gated on the
  env vars like the existing sandbox tests.
- [ ] `bun run check` (or its parts by hand, said so).
- [ ] Commit `docs(azure): the cost tools, their auth and their limits`.
