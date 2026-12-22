# Cost step 6: the CloudHealth connector — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A new `cloudhealth` connector: cost, dimension, perspective, budget, anomaly and rightsizing reads, plus budget create / update / delete and anomaly feedback, each write behind the consent kit.

**Architecture:** Two vendor APIs behind one connector. REST (`https://chapi.cloudhealthtech.com`) serves cost reports and perspectives with the API key as a bearer token. GraphQL (`https://apps.cloudhealthtech.com/graphql`) serves budgets, anomalies and rightsizing with a 15-minute token got from the same key. `server.ts` is a bootstrap, `tools.ts` the surface, `src/tools/` one module per resource, one mapper module per object, as in `connectors/datadog`.

**Tech Stack:** Bun, TypeScript strict, zod 4, `shared/consent-kit.ts`, `shared/env-json-api.ts`, `shared/cost-kit.ts`, `scripts/connector-tool-harness.ts`.

**Spec:** `docs/superpowers/specs/2026-12-20-cost-connectors-design.md` (step 6). Owner rulings 2026-12-22: writes are budget create / update / delete and anomaly feedback; perspectives are read only; rightsizing covers EC2, RDS, EBS, S3 and Azure VMs.

## Global Constraints

- Every CLAUDE.md non-negotiable: writes only through `createWriteToolRegistrar`; credentials from `process.env` only; no `any`; no non-null assertion; platform equality.
- Both base URLs are constants. Manifest `permissions.network`: `["chapi.cloudhealthtech.com", "apps.cloudhealthtech.com"]`.
- One credential, `CLOUDHEALTH_API_KEY`, read per call with `requiredEnv`. Missing, every tool refuses with "CLOUDHEALTH_API_KEY is not set" before any request.
- The key is never in a URL (`?api_key=` is documented; do not use it), an answer or an error. The login request holds it in its body, so a login failure reports the HTTP status or "the login reply held no access token" and never quotes the reply, its `errors` included.
- Every GraphQL POST goes through `createJsonSender`, which refuses a redirect, so neither the key nor a token follows one.
- Error prefix `CloudHealth`. A GraphQL reply is HTTP 200 even when it failed: any non-empty `errors` array is an error, at most 3 messages of 200 characters each. For a mutation the error adds "read it back before retrying".
- Amounts: `finiteNumber`, or `strictNumber` for rightsizing (the documented replies hold numeric strings). Never coerced, never 0 for unreadable. `currency` is null everywhere: CloudHealth names none.
- New write amounts are whole (`z.number().int("a whole amount").min(1).max(1e12)`), because the consent kit's canonical JSON refuses fractions. Stored fractions go back as they were.
- Never returned or recorded: `createdBy` (budgets, anomaly feedback), an anomaly feedback's `id` (it can end in the user's CRN), and rightsizing `tags` (free text that names owners). Every object is mapped through an allow-list, and the queries do not ask for those fields.
- Reads time out (REST GET and GraphQL queries 60 s, login 15 s); mutations do not.
- Every reply shape is UNVERIFIED against a live account and the README says so.
- New-connector chores: root `package.json` `exports`; count 102 → 103 in `scripts/connector-gates.test.ts` and every prose count (`git grep -nw 102`); launcher 47 / 55 → 48 / 55 of 103 in Task 1 (read only so far), 47 / 56 in Task 5; one `arg-overrides.ts` entry for `cloudhealth`, started in Task 1 with the perspective id and extended by each task that adds an argument the generic values cannot fill. `CLOUDHEALTH_TOOL_NAMES` multi-line, written by `bun run sync:tool-names`.

## Review Focus

1. **A delete that reaches something else.** CloudHealth has one mutation, `delete(id)`, for every object type. Only `crn:<digits>:budget/<uuid>` may reach it, and the budget is read first and must come back as `__typename: "Budget"` with that id.
2. **Text that changes the query.** The budget input type has no published name, so `input` is written inline. A name such as `x", isActive: false, name: "y` must arrive as that name.
3. **An update that loses months.** Whether `updateBudget` merges or replaces `data` is not documented, so an update with entries sends every stored month and group with the changes laid over, and refuses a budget it cannot read whole. An update without entries sends no `data` at all, as CloudHealth's own rename example does.
4. **A number under the wrong label.** The report is a bare cube. The `groupBy` dimensions must match what was asked, in order, and the first dimension's labels must be dates of the granularity (the docs show it named both `time` and `Past-12-Months`, so its name is not checked); `total` members are skipped in every dimension; any length mismatch is an error.
5. **A window silently cut short.** Daily data is at most 31 days and ends yesterday. The answer says which days it covers, and a window outside them is an error, not an empty list.
6. **A token used after its key changed or expired.** The token is cached per key for at most 14 minutes. A 401 drops it only when it is still the token that request used.

---

## Docs check (2026-12-22)

Captured under the session scratchpad: `ch/apidocs.txt` (REST), `ch/g/graphql.txt` (GraphQL).

**REST.** `Authorization: Bearer <api key>`, `Accept: application/json`. URI at most 4000 characters.
- `GET /olap_reports/cost/history?interval=daily|monthly&dimensions[]=…&measures[]=cost&filters[]=<dim>:select:<m1>,<m2>` (or `:reject:`) `&collapse_null_arrays=1`. Default range: daily 31 days ending the previous full day; monthly 12 months including the current one. Reply `{ dimensions: [{ "<name>": [{ label, name }] }], data: <nested arrays in dimension order, leaf [n|null] per measure>, status: "ok", updated_at }`. `null` is no data, `0` is zero. `collapse_null_arrays` replaces an all-null array by `null`. Each dimension starts with `{ name: "total" }`.
- `GET /olap_reports/cost/history/new`: `{ dimensions: [{ label, name, members: [{ label, name }] }], measures }`. A perspective is a dimension there.
- `GET /v1/perspective_schemas?active_only=true`: `{ "<id>": { name, active } }`. `GET /v1/perspective_schemas/<id>`: `{ schema: { name, include_in_reports, rules, merges, constants } }`.

**GraphQL.** `POST /graphql` with `{ query, variables }`.
- `mutation Login($apiKey: String!) { loginAPI(apiKey: $apiKey) { accessToken } }`; the token lives 15 minutes.
- `budgets { id name cloud }`; `node(id: $id) { … on Budget { cloud name useAmortization isActive fiscalStart fiscalEnd type data { period amount … on CategorizedBudgetAllocation { perspectiveId perspectiveGroupId } } } }`; `createBudget(input: {…})`, `updateBudget(id: $id, input: { name useAmortization useRollover data })`, `delete(id: $id)` → `true`. Ids look like `crn:17748:budget/<uuid>`. A document over 15,000 tokens is refused (Broadcom KB 440925). A budget whose `useAmortization` is null is missing from Forecasting (KB 452806), so it is always sent. Budgets carry no spend and no currency.
- `costAnomalies(first, filterRules: [{ field, filterType, filterValues }], sortRules)` → `edges { node }`; `pageInfo` is not shown for it. Filters: `cloud` EQ, `status` EQ active|inactive, `timePeriod` GT `LAST_90`. Ids look like `crn:1:cost-anomaly/customer=1|cloudRegion=…|service=…|usageAccountId=…|start=…`.
- `saveAnomalyFeedback(input: { anomalyIds: [..] feedback: YES })` → `costAnomalyFeedback [{ id feedback createdAt costAnomaly }]`, `costAnomaly` null in the sample. The documented meanings overlap: YES "the anomaly was expected", NO "unexpected", EXPECTED "no, this was an expected anomaly".
- `rightsizingRecommendations(requestInput: RightsizingRecommendationRequestInput!, after, first, sortRules)` → `edges { node }`, `totalCount`, `pageInfo { endCursor hasNextPage }`.

**Not covered (say so in the README):** perspective and saved-report writes, commitment discounts, forecasts, efficiency targets, FlexReports, partner APIs, sub-organizations, Azure/GCP/OCI REST cost reports (this report is the platform's Cost History).

---

### Task 1: The skeleton, the two clients and the perspective reads

**Files:**
- Create: `connectors/cloudhealth/{package.json,tsconfig.json,nimbus.extension.json,README.md}`, `src/server.ts`, `src/tools.ts`, `src/client.ts`, `src/graphql.ts`, `src/tools/registrars.ts`, `src/tools/perspectives.ts`, `test/{fixtures,client.test,graphql.test,perspective.test}.ts`
- Modify: root `package.json`, `scripts/connector-gates.test.ts`, prose counts

**Interfaces — produces:**
- `client.ts`: `CloudhealthClient { get(path): Promise<unknown>; query(document, variables?): Promise<Record<string, unknown>>; mutate(document, variables?): Promise<Record<string, unknown>> }` (the last two resolve to `data`), `cloudhealthClient(deps: { fetch?: JsonFetch; now: () => number })`, `withQuery(path, params: URLSearchParams)` (throws "the query is too long for CloudHealth; use fewer or shorter filters" when the whole URL exceeds 4000), `orNotFound(fn, missing)`, `at`, `requiredList`, `requiredObject`, `mapList` (same contracts as `connectors/datadog/src/client.ts`).
- `graphql.ts`: `gqlLiteral(value: GqlValue): string` with `type GqlValue = string | number | boolean | GqlEnum | readonly GqlValue[] | { readonly [key: string]: GqlValue | undefined }`, `gqlEnum(name: string): GqlEnum`. A string is `JSON.stringify(value)` (a valid GraphQL string literal); an enum and an object key must match `/^[A-Za-z_][A-Za-z0-9_]*$/` or it throws; an `undefined` member is left out; a non-finite number throws.
- `tools.ts`: `CLOUDHEALTH_TOOL_NAMES`, `CloudhealthServer`, `CloudhealthDeps { fetch?; now? }`, `registerCloudhealthTools(server)`, `registerCloudhealthToolsWith(server, deps)`.

- [ ] **Step 1: Failing tests.**
  - `graphql.test.ts`: `gqlLiteral({ a: 'x", b: false, c: "y', n: 1.5, e: gqlEnum("AWS"), l: [{ k: "é\n" }], skip: undefined })` equals `{a: "x\", b: false, c: \"y", n: 1.5, e: AWS, l: [{k: "é\n"}]}` (the `\n` escaped); `gqlEnum("AWS) {")` throws.
  - `client.test.ts` (a stub answers the login, then the query): one login serves two queries inside 14 minutes; a later query logs in again; a changed key logs in again; two queries at once share one login; a 401 on a query drops the token, fails that call and the next call logs in; the login sends the key only in the body, and queries send `Bearer <access token>`; a login answering 403 with the key in its body throws an error without the key; `{ errors: [{ message: "bad" }] }` on a 200 throws `CloudHealth: bad`, and from `mutate` ends "read it back before retrying"; a query request has an abort signal and a mutation has none; `withQuery` refuses a 4001-character URL.
  - `perspective.test.ts`: `cloudhealth_perspective_list` maps `{ "181": { name: "Function", active: true } }` to `{ items: [{ id: "181", name: "Function", active: true }], skipped: 0 }` and sends `active_only=true` unless `includeArchived`; `cloudhealth_perspective_get` takes `^\d{1,32}$`, returns `{ id, name, includeInReports, rules, merges, groups }` (`groups` from `constants[].list[]` as `{ id: ref_id, name, type }`, group types only: `Dynamic Group`, `Dynamic Group Block`, `Static Group`; the other constants name assets, IAM users among them. `includeInReports` reads `true` and `"true"` alike, else null), and a 404 reads "no CloudHealth perspective 181".
- [ ] **Step 2:** `bun test connectors/cloudhealth` — FAIL (modules missing).
- [ ] **Step 3: Implement**, plus the chores. The token cache is local to `cloudhealthClient` (`{ key, token, expiresAt }` and one in-flight login per key); `shared/access-token-cache.ts` never expires a token, so it does not fit.
- [ ] **Step 4:** `bun run sync:tool-names`, `bunx biome check --write connectors/cloudhealth scripts`, `bun run typecheck`, `bun test connectors/cloudhealth scripts/connector-tool-contract.test.ts scripts/connector-boot.test.ts scripts/connector-gates.test.ts scripts/exports-map.test.ts` — PASS.
- [ ] **Step 5: Commit** `feat(cloudhealth): a new connector, with perspective reads`.

### Task 2: Cost and dimensions

**Files:**
- Create: `src/cost-report.ts`, `src/tools/costs.ts`, `test/cost-report.test.ts`, `test/cost-list.test.ts`
- Modify: `shared/cost-kit.ts` (+ its test), `connectors/datadog/src/cost-row.ts`, `src/tools.ts`

**Interfaces:**
- Consumes: Task 1's client.
- Produces: `shared/cost-kit.ts` `largestGroups(groups: readonly (readonly CostRow[])[], limit: number): { items: CostRow[]; groupsLeftOut: number; amountLeftOut: number }` — ranks by absolute total, drops empty groups, keeps the sign in `amountLeftOut`. Datadog's `costRows` uses it; its tests pass unchanged.
- `costReport(root, { dimensions: readonly string[]; granularity: "daily" | "monthly" }): { groups: CostRow[][]; dates: string[] }`.

Tools:
- `cloudhealth_cost_list`: `granularity` (daily default, monthly), `groupBy` (0 to 2 unique dimension names), `filters` (dimension → 1 to 50 member names; a leading `!` rejects them), `sinceMs`, `untilMs`, `groupLimit` (1 to 500, default 50). Dimensions sent: `time`, then `groupBy`. Returns `{ items, nextCursor: null, skipped, groupsLeftOut, amountLeftOut, coveredFrom, coveredTo }`. A monthly row is dated the first of its month, as `aws_cost_list` does.
- `cloudhealth_cost_dimension_list`: without `dimension`, `{ items: [{ name, label, memberCount }], skipped }`; with it, that dimension's `members` (`{ name, label }`, at most 1000, `membersLeftOut`). `time` is left out.
- A dimension name matches `/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/`; a member name is 1 to 200 characters with no control character, `,` or `:` (they separate a filter's parts).

- [ ] **Step 1: Failing tests.**
  - Mapping: time × service with `total` members first in both, days `2026-12-01`, `2026-12-02`: rows only for real members, `groups: [{ name: "AWS-Service-Category", value: "EC2 - Compute" }]`, currency null; `null` leaf gives no row, `0` gives a 0 row; a collapsed `null` row gives none; leaf `7` and `[7]` read the same; leaf `"7"` counts in `skipped`.
  - Errors: `groupBy` dimensions in another order or name; a data row shorter than its members; `status: "error"`; a day label that is not a date for the granularity; a member with no label.
  - Tool: the request's exact parameter list; without `sinceMs` and `untilMs` the whole report comes back; a daily window keeps days with `start of sinceMs's UTC day <= day < untilMs`, a monthly one keeps every month the window touches; `coveredFrom`/`coveredTo` are the report's first and last date; a window wholly outside throws "CloudHealth's daily report covers 2026-11-21 to 2026-12-21; use granularity monthly for older cost", and for monthly "CloudHealth's monthly report covers 2026-01 to 2026-12"; `collapse_null_arrays` nulls are read at any depth; `!` becomes `reject`; `largestGroups` cuts after the window is applied.
- [ ] **Step 2:** run — FAIL. **Step 3:** implement. **Step 4:** typecheck; `bun test connectors/cloudhealth connectors/datadog shared` — PASS.
- [ ] **Step 5: Commit** `feat(cloudhealth): cost by perspective, account and service`.

### Task 3: Anomalies and rightsizing

**Files:** Create `src/anomaly.ts`, `src/recommendation.ts`, `src/tools/{anomalies,recommendations}.ts`, `test/{anomaly,recommendation}.test.ts`; modify `src/tools.ts`, `test/fixtures.ts`.

**Interfaces — produces:** `anomalyIdArg` (`/^crn:\d{1,20}:cost-anomaly\/[^\x00-\x1f\x7f,"\\]{1,512}$/`), `tenantOf(id): string` (the digits after `crn:`), `cloudhealthAnomaly(raw)`, `readAnomaly(client, id)` (checks `__typename === "CostAnomaly"` and the id), `cloudhealthRecommendation(raw, assetType)`.

- Anomaly: `{ id, accountId, accountName, cloud, startDate, endDate, status, cost, costImpact, costImpactPercentage, durationDays, dimensions: [{ name, value }], feedback: [{ feedback, createdAt }] }`; `durationDays` null for `-1`. List args: `cloud` (aws, azure, gcp), `status`, `limit` 1 to 200 default 50; always `timePeriod GT LAST_90` and `startDate DESC`. No cursor is documented: when `limit` rows come back, `mayHaveMore: true`.
- Recommendation (`cloudhealth_recommendation_list`): `assetType` (required: `AWS_EC2`, `AWS_RDS`, `AWS_EBS`, `AWS_S3`, `AZURE_VM`), `evaluationDuration` (`LAST_7_DAYS` default, `LAST_30_DAYS`, `LAST_60_DAYS`, `PREV_MONTH`; S3 always `LAST_4_WEEKS`, and giving one for S3 is refused), `limit` 1 to 100 default 50, `cursor`. Efficiency target `crn:0:rightsizing/<assetType>_EfficiencyTarget:system_avg` (`:system` for S3); `returnAllInstances: false`; sorted by saving, largest first.
  - Shared shape: `id` = `targetAsset.id`; `provider` AWS or Azure; `accountId`, `resource` (`awsInstanceId`, `volumeId`, bucket `name`, `azureInstanceId`); `service` EC2, RDS, EBS, S3 or Virtual Machines; `type` "terminate" or "resize" ("storage class" for S3); `category` "rightsizing"; `status` = `currentUtilizationStatus`; `description` such as "r5ad.24xlarge to r5ad.large"; `saving` `{ amount: projectedMonthlySavings, period: "month", currency: null }`, and for S3 `projectedSavingsByCost`; `resourcesAffected`, `createdAt` and `documentationUrl` null.
  - Beside it: `resourceName`, `accountName`, `current`, `recommended` (the `bestFit` option's type, class or volume type), `currentMonthlyPrice`, `projectedMonthlyPrice` (S3: `currentCost`, `projectedCost`), `savingBasis` ("list price", or "actual cost" for S3), `metrics: [{ name, aggregation, value, status }]`. The `…ByCost` fields are a beta for the other types, so they are not asked for.
  - Selections per type (`targetAsset` type; `options` type; what `current` / `recommended` read; sort field): `AWS_EC2` — `EC2Instance { id awsInstanceId name account { … on AwsAccount { accountId name } } instanceType { … on AWSInstanceType { name } } }`; `EC2InstanceRecommendedOption { bestFit instanceType { … on AWSInstanceType { name } } }`; `instanceType.name`; `projectedMonthlySavings`. `AWS_RDS` — the same with `RDSInstance` and `RDSInstanceRecommendedOption`. `AWS_EBS` — `EBSVolume { id volumeId name volumeType account {…} }`; `EBSVolumeRecommendedOption { bestFit name }`; `volumeType` / `name`; `projectedMonthlySavings`. `AWS_S3` — `S3Bucket { id name storageClass account {…} }`; `S3BucketRecommendedOption { bestFit storageClass }`; `storageClass`; `projectedSavingsByCost`. `AZURE_VM` — `AzureVmInstance { id azureInstanceId name subscription { … on AzureSubscription { name } } instanceType { … on AzureInstanceType { name } } }`; `AzureVmInstanceRecommendedOption { bestFit instanceType { … on AzureInstanceType { name } } }`; `instanceType.name`; `projectedMonthlySavings`.
  - `processingFlagsMap` is not sent. With `terminateRecommendation: true` the description is "terminate <current>" and `recommended` null; with no `bestFit` option `recommended` is null and the description is "<current>: no best-fit option".
  - Azure's `subscription.accountId` is CloudHealth's own id, not the subscription's; `accountId` is the GUID read from `azureInstanceId` (`/subscriptions/<guid>/`), else null.

- [ ] **Step 1: Failing tests** from the documented samples, one per asset type, asserting the whole mapped object; S3's string amounts read as numbers; `tags` never in the answer; the exact `requestInput` per type; paging (`hasNextPage` true → `endCursor`, true with no cursor → an error, not a silent last page); an anomaly answer without `createdBy`; a `node` of another type refused.
- [ ] **Steps 2–4** as Task 2. **Step 5: Commit** `feat(cloudhealth): cost anomalies and rightsizing recommendations`.

### Task 4: Budget reads

**Files:** Create `src/budget.ts`, `src/tools/budgets.ts`, `test/budget.test.ts`; modify `src/tools.ts`, `test/fixtures.ts`.

**Interfaces — produces:** `budgetIdArg` (`/^crn:\d{1,20}:budget\/[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$/`), `BUDGET_FIELDS` (the GraphQL selection, `__typename` and `useRollover` included, `createdBy` not), `CloudhealthBudget = Budget & { id, cloud, isActive, useAmortization, useRollover, fiscalStart, fiscalEnd, entries: [{ month, amount, perspectiveId, perspectiveGroupId }], entriesSkipped }`, `cloudhealthBudget(raw, nowMs)`, `readBudget(client, id): Promise<Record<string, unknown>>` (refuses `null`, another `__typename` or another id with "no CloudHealth budget <id>"), `budgetPreState(raw)`.

- `limit` is this UTC month's sum over groups, null when none or one is unreadable; `period` "MONTHLY"; `actualSpend` and `forecastedSpend` null (CloudHealth gives none); `startDate` is `<fiscalStart>-01`, `endDate` the last day of `fiscalEnd`.
- `cloudhealth_budget_list` returns `{ items: [{ id, name, cloud }], skipped }` — the list query is documented with only those fields.

- [ ] **Step 1: Failing tests:** the mapping; `limit` for a categorized budget with two groups in one month; `readBudget`'s three refusals; pre-state without `createdBy`; a hostile id refused before any request.
- [ ] **Steps 2–4** as Task 2. **Step 5: Commit** `feat(cloudhealth): read budgets`.

### Task 5: The four writes

**Files:** Create `src/budget-body.ts`, `src/tools/{budget-writes,feedback}.ts`, `test/{budget-writes,feedback}.test.ts`; modify `src/tools.ts`, `nimbus.extension.json` (`hitlRequired: ["write", "delete"]`), `scripts/connector-write-scope/data.ts`, `scripts/connector-tool-contract/arg-overrides.ts` when the contract test needs it, `docs/standalone-launcher.md`.

**Interfaces — produces:** `createRefusal(args)`, `updateRefusal(args)`, `createInput(args)`, `updateInput(raw, args)` returning `GqlValue` objects.

Scope env `NIMBUS_MCP_CLOUDHEALTH_WRITE_SCOPE`, kinds `cloud`, `budget`, `tenant`:

| Tool | `mutates` | recoverable | scope target | pre-state |
| --- | --- | --- | --- | --- |
| `cloudhealth_budget_create` | `cloudhealth.budget.create` | true | `cloud:<cloud>` | – |
| `cloudhealth_budget_update` | `cloudhealth.budget.update` | false | `budget:<id>` | the budget |
| `cloudhealth_budget_delete` | `cloudhealth.budget.delete` | false | `budget:<id>` | the budget |
| `cloudhealth_anomaly_feedback_update` | `cloudhealth.anomaly.update` | false | `tenant:<digits>` | the earlier feedback |

Anomaly ids are made daily, so nobody can list them in a scope beforehand; the tenant in the id is the narrowest stable term.

- Create: `name` (1 to 255), `cloud` (`AWS`, `AZURE`, `GCP`), `fiscalStart` (`YYYY-MM`; `fiscalEnd` is 11 months later, 12 months in all), `entries` (1 to 600 of `{ month, amount, perspectiveId?, perspectiveGroupId? }`), `useAmortization` (default false, always sent), `useRollover` (default false). `isActive: true`. `type` is `CATEGORIZED` when entries have perspective ids, else `TOTAL`. Refused in both modes: an entry with one perspective id and not the other; a mix of entries with and without; more than one `perspectiveId`; a month outside the 12; a month and group given twice; a group without all 12 months (the documented sample sends one month and gets twelve back, so CloudHealth may fill the rest itself).
- Update: `budgetId`, `name?`, `useAmortization?`, `useRollover?`, `entries?`; at least one. Reads first. Sends only the fields given; with `entries`, every stored entry goes too, the given ones laid over by month and group. Refused: an unreadable stored entry, no entries, two stored entries alike, an entry of the wrong kind (grouped or not), another `perspectiveId` than the budget's, a month outside the fiscal year, more than 900 entries in all (a document over 15,000 tokens is refused by CloudHealth). Updates of one budget take turns (`inTurn`, as in `connectors/datadog/src/tools/budget-writes.ts`; move it to `shared/in-turn.ts` with a test and use it in both).
- Create and update answers must hold a budget with the id (any id for a create); otherwise "CloudHealth's reply did not confirm the budget; the change was sent, read it back before retrying".
- Delete: `readBudget` first, then `delete`; anything but `true` is an error.
- Feedback: `anomalyId`, `feedback` (`YES`, `NO`, `EXPECTED`). The description quotes CloudHealth's three meanings and says YES and EXPECTED overlap in its documentation. Reads the anomaly first (an unknown id is refused), sends exactly one id, and the reply must hold exactly one entry with the feedback sent.

- [ ] **Step 1: Failing tests**, following `connectors/datadog/test/budget-writes.test.ts`: exact documents; the hostile name of Review Focus 2 parsed back out of the sent document; every refusal in gateway and standalone mode with no request made; the merge; two updates at once keep both changes; a budget delete for `crn:1:cost-anomaly/…` refused at the schema; a `node` answering another type stops the delete; an `errors` reply to a mutation is not a success; scope in and out for all four; pre-state without people; the login is made after approval only.
- [ ] **Steps 2–4** as Task 2, with `scripts/connector-write-scope.test.ts`, `scripts/write-registration-shape.test.ts`, `standalone` and the four audits.
- [ ] **Step 5: Commit** `feat(cloudhealth): budget writes and anomaly feedback behind consent`.

### Task 6: Docs, sandbox tests, full check

- [ ] README (tools, environment, write scope, how cost is read, what is not covered, what is unverified, feedback's overlapping meanings, one token per 15 minutes); manifest description; `docs/configuration.md` (scope kinds, and the "Redirects" list if a write refuses one); `ROADMAP.md` step 6 row; the design's step 6 row with the owner's rulings.
- [ ] `test/sandbox.test.ts`: live reads with `CLOUDHEALTH_API_KEY`; live writes with `CLOUDHEALTH_SANDBOX_CLOUD` too (create a throwaway budget for next year, change one month, check the other survived, delete it), cleaned up by name. No live feedback write: it cannot be undone.
- [ ] Hand-check the registrar of all 13 tools. `bun run check` — exit 0.
- [ ] **Commit** `test(cloudhealth): live sandbox reads and budget writes` and `docs(cloudhealth): the connector and its write scope`.

## Hand-off

Gateway: `cloudhealth` is already a service there (gateway-only sync), so its catalog entry, manifest, spawn wiring and credential (`cloudhealth.api_key` → `CLOUDHEALTH_API_KEY`) need joining to this connector; four write rows for the owner's ruling.
