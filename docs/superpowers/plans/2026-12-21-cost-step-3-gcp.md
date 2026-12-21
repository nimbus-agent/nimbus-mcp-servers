# Cost step 3 — GCP cost reads and writes — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The existing `gcp` connector reads GCP spend (from the Cloud Billing export in BigQuery),
budgets and Recommender cost recommendations in the cost kit's shapes, and writes budgets and
recommendation state (claimed, succeeded, failed, dismissed) behind the consent gate.

**Architecture:** The new tools call Google's REST APIs over HTTPS (owner, 2026-12-21: option A),
not `gcloud`, and spend is read from the billing export through BigQuery's REST API by this
connector (owner, 2026-12-21: option A), not by pointing at the `bigquery` connector. One transport
file, `connectors/gcp/src/google-api.ts`, gets a `cloud-platform` token and sends one request per
call to an allow-listed Google host with `redirect: "manual"` and a timeout, refusing any 3xx, and
throws a typed `GoogleApiError`. Pure converters (`billing-export.ts`, `budgets.ts`,
`recommender.ts`) are tested on documentation-shaped replies. The 12 tools are registered by
`registerGcpCostTools` in `connectors/gcp/src/cost-tools.ts`, which `registerGcpTools` calls with
its two registrars. The four existing `gcloud` tools are unchanged. The shape follows the Azure
step (`connectors/azure/src/arm.ts`, `cost-tools.ts`), which a fresh review passed; read it first.

**Tech Stack:** Bun, TypeScript strict, zod, `fetch`, WebCrypto (`crypto.subtle`, RS256), Biome.
No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-20-cost-connectors-design.md` (step 3 row; Goals;
Anti-goals; Constraints).

**Reviewed:** Antigravity, 2026-12-21; its findings are folded in. Two were taken in another form:
instead of per-tool test fixtures, `gcp_cost_recommendation_list` takes one `parent`; and the
model-chosen byte cap is limited to 100 GiB unless the operator raises it, rather than left at
1 TiB. Its claim that `customPeriod.endDate` is inclusive is taken but marked UNVERIFIED.

## Global Constraints

- CLAUDE.md non-negotiables: every mutating tool through `createWriteToolRegistrar`; credentials
  from `process.env` only (a key FILE named by an env var is read, never a Vault); no `any`; LF; no
  backslashes in Bash heredocs (use Write/Edit).
- **The token** (scope `https://www.googleapis.com/auth/cloud-platform`), in this order:
  1. `GOOGLE_APPLICATION_CREDENTIALS` set (trimmed, non-empty): read that file (JSON). `type: "service_account"`: sign a JWT, header `{"alg":"RS256","typ":"JWT"}` (plus `kid`
     = `private_key_id` when present), claims `{iss: client_email, scope, aud, iat: now, exp: now +
     3600}`, RSASSA-PKCS1-v1_5 SHA-256 over the PKCS#8 `private_key` via `crypto.subtle`, then POST
     `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=<jwt>` (form) to the token
     URI. `type: "authorized_user"`: POST `grant_type=refresh_token` with its `client_id`,
     `client_secret`, `refresh_token`. Any other type (`external_account`,
     `impersonated_service_account`, …) is an error naming the type and saying to use a service
     account key or `gcloud`. The token URI is `https://oauth2.googleapis.com/token`: a
     `token_uri` that is present and differs is refused (an `authorized_user` file usually has
     none, which is fine), and so is a `universe_domain` that is present and not `googleapis.com`,
     so a crafted file cannot send a signed assertion or a refresh token to another host. The file
     is read at most 65,537 bytes (a larger one is refused before parsing, so `/dev/zero` cannot
     hang it), and every read, JSON, PEM or `crypto.subtle` failure is rethrown as a fresh error
     naming "the key file GOOGLE_APPLICATION_CREDENTIALS names", never the original message or
     cause (an `ENOENT` message quotes the path).
  2. Unset: `gcloud config config-helper --format=json` through `runCliJsonThrowing` with
     `gcloudEnv()` (no caller value in argv), reading `credential.access_token` and
     `credential.token_expiry` (lifetime only when it parses as an ISO time WITH `Z` or an offset;
     else this call only). gcloud reads `CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE`, which the gateway
     sets beside the key path.
  A token is reused until 60 s before it expires and dropped on a 401. Token requests: `redirect:
  "manual"`, 60 s timeout (the gcloud step too, as Azure's `az` step). No key, assertion, refresh
  token or access token appears in a result, error or log; a token-endpoint error quotes only an
  OAuth `error` code matching `^[A-Za-z0-9_.-]{1,64}$`; an error about the key file never quotes
  the file or its path ("the key file GOOGLE_APPLICATION_CREDENTIALS names").
- **Hosts.** `oauth2.googleapis.com`, `billingbudgets.googleapis.com`,
  `recommender.googleapis.com`, `bigquery.googleapis.com`; the last three are added to
  `nimbus.extension.json`. A next-page token is passed back as a query value, never a URL.
- **Model-chosen path values** are checked at the schema against the exact forms below and each
  segment is `encodeURIComponent`-encoded; query values likewise. A BigQuery table cannot be a
  query parameter (docs), so the export table is the ONE value interpolated into SQL, and only
  after a strict pattern (Task 1).
- "A guessed number" is an anti-goal: a malformed amount is dropped and counted in `skipped`; a
  missing currency is `null`. Money (`units` string + `nanos`) is read exactly: `units` must be an
  integer string, `nanos` an integer of the same sign, else `null`.
- "A surprise bill" is an anti-goal: BigQuery bills on-demand scans at $6.25 per TiB. Every query
  sets `maximumBytesBilled` (a caller argument, default 10 GiB; a read prompts nobody, so the
  model may choose at most 100 GiB, about $0.61, unless `NIMBUS_MCP_GCP_MAX_BYTES_BILLED` raises
  that ceiling, to at most 1 TiB), filters on the
  table's partition column when it has one (read first with the free `tables.get`, as the
  gateway's `gcp-billing-query.ts` does), never retries, and an incomplete job is returned as a
  cursor, never re-queried. The description states the price and the cap.
- Reply shapes come from Google's REST reference (docs check below); what it did not confirm is
  marked UNVERIFIED in the README; the sandbox test covers the reads.
- No new connector; the count in `scripts/connector-gates.test.ts` does not change.
- After the tools exist: `bun run sync:tool-names`; each new tool's registrar checked by hand.
- `bun run check`; where Biome stops on `.claude/worktrees/` configs, run its parts by hand and say so.
- Ships its writes before the gateway's write rulings (owner, 2026-12-20).

## Review Focus

1. An export table carrying a backtick, space, `;`, `--`, a legacy `project:dataset.table`, or
   four parts; a label key carrying a quote: refused at the schema, before any request; a label key
   reaches SQL only as a named parameter — Task 2.
2. A key file whose `token_uri` is another host, whose `type` is `external_account`, or whose
   `private_key` is not PKCS#8 PEM: refused before any request, and the error quotes neither the key
   nor the path — Task 1.
3. A query over the byte cap: one POST, an error naming the cap and the price, no retry; an
   incomplete job: `{items: [], pending: true, nextCursor}`, and calling again with that cursor GETs
   the job's results (no second POST, so no second scan) — Task 2.
4. Money `{units: "-12", nanos: -500000000}` is -12.5; `{units: "1.5"}` or mixed signs is `null` and
   counted, never coerced — Tasks 3 and 4.
5. `markDismissed` on a CLAIMED recommendation, or any mark on a DISMISSED one: refused naming the
   state, with no POST; a 409 or 412 on a mark or a budget PATCH reads "changed since it was read" —
   Tasks 5 and 6.

## Docs check (2026-12-21)

From Google's REST reference (docs.cloud.google.com, developers.google.com) on 2026-12-21:

- **Service-account token:** RS256 JWT, claims `iss`, `scope`, `aud =
  https://oauth2.googleapis.com/token`, `iat`, `exp` (at most one hour); `POST` form
  `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=…`; reply `{access_token,
  token_type, expires_in}`; error `{error, error_description}`. `gcloud` does not use
  `GOOGLE_APPLICATION_CREDENTIALS` for its own sign-in.
- **Budgets** (`https://billingbudgets.googleapis.com/v1`): `POST|GET billingAccounts/{id}/budgets`
  (list: `pageSize` ≤ 100, `pageToken`, `nextPageToken`), `GET|PATCH|DELETE {name}` with name
  `billingAccounts/{id}/budgets/{budgetId}`; PATCH takes `updateMask`. Budget `{name, displayName
  (≤ 60), budgetFilter{projects[], services[], calendarPeriod MONTH|QUARTER|YEAR | customPeriod
  {startDate, endDate} (endDate optional and, per the review, inclusive; default MONTH), creditTypesTreatment, labels},
  amount{specifiedAmount Money | lastPeriodAmount {}}, thresholdRules[{thresholdPercent (a
  fraction: 0.5 = 50%), spendBasis CURRENT_SPEND|FORECASTED_SPEND}],
  notificationsRule{monitoringNotificationChannels (≤ 5), disableDefaultIamRecipients, …}, etag}`.
  `specifiedAmount.currencyCode` must match the billing account's currency. No spend is returned.
  Roles: Billing Account Costs Manager or Administrator to write, Viewer to read.
- **Recommender** (`https://recommender.googleapis.com/v1`): `GET
  {parent}/recommendations` with parent `projects/{p}/locations/{l}/recommenders/{r}` (also
  `billingAccounts/…`, `folders/…`, `organizations/…`), `filter` (`stateInfo.state`,
  `recommenderSubtype`, `priority`, ≤ 500 chars), `pageSize`, `pageToken`. No wildcard location or
  recommender, no category filter. `POST {name}:markClaimed|:markSucceeded|:markFailed` with
  `{etag, stateMetadata?}` (keys `^[a-z0-9][a-z0-9_.-]{0,62}$`, values `^[a-zA-Z0-9_./-]{0,255}$`),
  from ACTIVE, CLAIMED, SUCCEEDED or FAILED; `POST {name}:markDismissed` with `{etag}`, from ACTIVE
  only. There is no way back to ACTIVE. Cost recommenders: `google.compute.instance.IdleResourceRecommender`,
  `google.compute.disk.IdleResourceRecommender`, `google.compute.address.IdleResourceRecommender`,
  `google.compute.image.IdleResourceRecommender`, `google.compute.commitment.UsageCommitmentRecommender`,
  `google.compute.IdleResourceRecommender`, `google.compute.RightSizeResourceRecommender`,
  `google.cloudsql.instance.IdleRecommender`, `google.cloudsql.instance.OverprovisionedRecommender`,
  `google.run.service.CostRecommender`, `google.storage.bucket.SoftDeleteRecommender`,
  `google.bigquery.capacityCommitments.Recommender`, `google.bigquery.table.PartitionClusterRecommender`,
  `google.cloudbilling.commitment.SpendBasedCommitmentRecommender` (MachineTypeRecommender is
  Performance, not Cost). A budget's `budgetFilter.projects` takes project NUMBERS
  (`projects/123456789012`); the list's `scope` takes an id or a number (review, 2026-12-21).
- **BigQuery** (`https://bigquery.googleapis.com/bigquery/v2`): `POST projects/{p}/queries` `{query,
  useLegacySql: false (default true), maximumBytesBilled (string), parameterMode: NAMED,
  queryParameters[{name, parameterType{type}, parameterValue{value}}], timeoutMs, maxResults}`;
  reply `{jobComplete, jobReference{projectId, jobId, location}, schema, rows, pageToken,
  totalRows}`; `GET projects/{p}/queries/{jobId}?location&pageToken&maxResults&timeoutMs` for an
  incomplete job or the next page. A query over `maximumBytesBilled` fails before running and is
  not billed ("Query exceeded limit for bytes billed"). Identifiers cannot be parameters.
- **Export** (`gcp_billing_export_v1_<account>`): `usage_start_time` TIMESTAMP, `service.description`,
  `sku.description`, `project.id`, `location.region`, `labels` ARRAY<STRUCT<key, value>>, `cost`
  FLOAT64, `currency`, `credits` ARRAY<STRUCT<…, amount>> (negative), `cost_type`, `invoice.month`.
  Net cost is `cost + SUM(credits.amount)`, summed as NUMERIC for exactness.

UNVERIFIED, decided here (README lists each): the key-file field names and the `authorized_user`
refresh grant (standard, not on a page read); `gcloud config config-helper`'s
`credential.access_token`/`token_expiry`; the billing-account id form
`^[0-9A-F]{6}-[0-9A-F]{6}-[0-9A-F]{6}$` (case-insensitive); the status of an etag mismatch (409
ABORTED or 412 FAILED_PRECONDITION, both read as "changed since it was read"); the
`bytesBilledLimitExceeded` reason (a 400 whose message says "bytes billed" counts too); the
standard export table's partitioning (read from `tables.get`, never assumed); the maximum number of
threshold rules (capped at 10 here); `primaryImpact.costProjection.cost` (Money, negative = a
saving) and `duration`; each recommender's location type; that `customPeriod.endDate` is
inclusive.

## Tools

| Tool | Kind | `mutates` | Scope target | `recoverable` / pre-state |
| --- | --- | --- | --- | --- |
| `gcp_cost_list` | read | | | |
| `gcp_budget_list` | read | | | |
| `gcp_budget_get` | read | | | |
| `gcp_cost_recommendation_list` | read | | | |
| `gcp_recommendation_get` | read | | | |
| `gcp_budget_create` | write | `gcp.budget.create` | `billing-account` = id | true / none |
| `gcp_budget_update` | write | `gcp.budget.update` | `budget` = its name | true / the GET |
| `gcp_budget_delete` | write | `gcp.budget.delete` | `budget` = its name | false / the GET |
| `gcp_recommendation_mark_claimed` | write | `gcp.recommendation.mark_claimed` | `recommendation` = its name | false / the GET |
| `gcp_recommendation_mark_succeeded` | write | `gcp.recommendation.mark_succeeded` | `recommendation` | false / the GET |
| `gcp_recommendation_mark_failed` | write | `gcp.recommendation.mark_failed` | `recommendation` | false / the GET |
| `gcp_recommendation_mark_dismissed` | write | `gcp.recommendation.mark_dismissed` | `recommendation` | false / the GET |

My calls (correct any): the four marks are `recoverable: false`, since none can return a
recommendation to ACTIVE. A budget's id is the server's, so create is scoped by its billing account
and update/delete by the budget's full name. A budget is `Budget & { displayName: string | null }`:
the kit has no display name, and the full resource name goes in `name` so get, update and delete
take what list returns; `actualSpend` and `forecastedSpend` are `null` (the API returns no spend;
the description points at `gcp_cost_list`). `scopeKinds` gains `billing-account`, `budget` and
`recommendation`. A tool's argument for a resource name is `budget` or `recommendation`, never
`name`, so the repo-wide sweeps' seeds do not collide with other connectors' `name`.

---

### Task 1: The Google transport, the token and the path guards

**Files:** Create `connectors/gcp/src/google-api.ts`, `connectors/gcp/src/gcp-paths.ts`; test
`connectors/gcp/test/google-api.test.ts`, `connectors/gcp/test/gcp-paths.test.ts`.

**Interfaces:**
- Produces: `type GoogleService = "billingbudgets" | "recommender" | "bigquery"`;
  `class GoogleApiError extends Error { status: number; reason: string | null; retryAfterSeconds: number | null }`
  (`reason`: the first `error.errors[].reason`, else `error.status`);
  `googleClient(deps?: { fetch?; gcloudToken?: () => Promise<unknown>; env?: () => Record<string, string | undefined>; readFile?: (path: string) => Promise<string>; now?: () => number; tokenTimeoutMs?: number }): GoogleCall`
  with `GoogleCall = (service, method: "GET" | "POST" | "PATCH" | "DELETE", path: string, query: Record<string, string>, body?: unknown, opts?: { timeoutMs?: number }) => Promise<{ status: number; body: unknown }>`
  (`path` starts with `/v1/` for billingbudgets and recommender, `/bigquery/v2/` for bigquery,
  holds no `//`, `?`, `#` or `.`/`..` segment, and the built URL's origin and path prefix are
  checked again after `new URL`; a failing gcloud step keeps `runCliJsonThrowing`'s stderr text,
  which the CLI contract test requires, and never the token;
  default timeout 30 s; empty or non-JSON 2xx resolves `body: null`; error text `Google <service>
  <METHOD> <path> <status>: <snippet ≤ 400>`).
- Produces (gcp-paths.ts): zod schemas `billingAccountId`, `projectId`
  (`^[a-z][a-z0-9-]{4,28}[a-z0-9]$`), `location` (`^[a-z0-9-]{1,63}$`), `costRecommender` (the
  enum of the docs check), `budgetResourceName` (`billingAccounts/{acct}/budgets/{id}`, id
  `^[A-Za-z0-9_-]{1,128}$`), `recommendationName` (`projects/{p}/locations/{l}/recommenders/{r}/recommendations/{id}`
  with `{r}` in `costRecommender`, or `billingAccounts/{acct}/locations/{l}/recommenders/google.cloudbilling.commitment.SpendBasedCommitmentRecommender/recommendations/{id}`,
  id `^[A-Za-z0-9_-]{1,256}$`, so a cost tool can never mark an IAM, security or performance
  recommendation), `recommenderParent` (`projects/{p}` or `billingAccounts/{acct}`),
  `projectNumber` (`^[0-9]{1,20}$`), `bqLocation` (`^[A-Za-z0-9-]{1,63}$`: `US`, `EU`,
  `us-central1`), `bqJobId` (`^[A-Za-z0-9_-]{1,1024}$`), `exportTable`
  (`^[a-z][a-z0-9-]{4,28}[a-z0-9]\.[A-Za-z0-9_]{1,1024}\.[A-Za-z0-9_]{1,1024}$`),
  `labelKey` (`^[a-z][a-z0-9_-]{0,62}$`), `notificationChannel`
  (`projects/{p}/notificationChannels/{digits}`), `stateMetadata` (a record of ≤ 10 entries with
  the docs' key and value patterns), `isoDay`; `parseRecommendationName(name)` →
  `{ parent: string; accountId: string; recommender: string }`; `encodedName(name: string): string`
  (split on `/`, encode each part).

- [ ] **Step 1: Write the failing tests.** `gcp-paths.test.ts`: every form above passes and each
  carries its refusals: `..`, an empty segment, `%2F`, `?`, `#`, whitespace, a control character, a
  host, a backtick, `;`, `project:dataset.table`, four-part tables, uppercase project ids; each
  message names the field. `google-api.test.ts` (fake fetch, injected `readFile` holding a key made
  with `crypto.subtle.generateKey` in the test): the service-account path POSTs a form to
  `https://oauth2.googleapis.com/token` with `redirect: "manual"`, and the assertion's header and
  claims decode to the values of the constraints and its signature verifies with the public key;
  the bearer goes to `https://<service>.googleapis.com<path>?<query>`; a token is reused, refreshed
  60 s before expiry and dropped on a 401; `authorized_user` POSTs the refresh grant;
  `external_account`, a `token_uri` of another host, a non-PKCS#8 key and a file over 64 KiB are
  refused before any fetch, with errors that contain neither the path nor any key text; unset, the
  injected `gcloudToken` is used, `token_expiry` with `Z` sets the lifetime and one without a zone
  does not; a gcloud step that never answers is abandoned at `tokenTimeoutMs`; a 3xx from either
  host is refused; a 401 token reply quotes only a plain OAuth code; a 429 sets
  `retryAfterSeconds` from `retry-after`; an error body `{error: {status: "ABORTED", errors:
  [{reason: "conflict"}]}}` gives `reason: "conflict"`; a path not under the service's prefix
  throws before any request.
- [ ] **Step 2: Run and watch them fail** (`bun test connectors/gcp/test/google-api connectors/gcp/test/gcp-paths`): module not found.
- [ ] **Step 3: Implement** both files. The JWT's three parts are base64url without padding. The
  gcloud step is `["gcloud", "config", "config-helper", "--format=json"]`.
- [ ] **Step 4: Run them; they pass.** Then `bun run typecheck`.
- [ ] **Step 5: Commit** `feat(gcp): a Google REST transport with a token from a key file or gcloud`.

### Task 2: `gcp_cost_list` from the billing export

**Files:** Create `connectors/gcp/src/billing-export.ts`, `connectors/gcp/src/cost-tools.ts`;
modify `connectors/gcp/src/tools.ts` (call `registerGcpCostTools(reg, registerWriteTool)`, extend
`scopeKinds`); test `connectors/gcp/test/billing-export.test.ts`, `connectors/gcp/test/cost-tools.test.ts`
and a plain `connectors/gcp/test/gcp-harness.ts` (as Azure's: tools captured per test, the mode
set by the test file through a callback, every call inside `withEnv` with a key file so no test
reaches a real `gcloud`).

**Interfaces:**
- Consumes: Task 1.
- Produces: `type ExportGroup = "service" | "sku" | "project" | "region" | "cost_type" | \`label:${string}\``;
  `partitionOf(meta: unknown): { kind: "ingestion" } | { kind: "column"; name: string; type: "TIMESTAMP" | "DATE" } | { kind: "none" }`;
  `exportSql(table: string, partition, groupBy: readonly ExportGroup[], granularity: "Daily" | "Monthly", basis: "net" | "gross"): { sql: string; params: QueryParameter[] }`
  (aliases `day`, `currency`, `amount`, `g0`, `g1`; `@start` and `@end` are `YYYY-MM-DD`; a label
  group is `(SELECT l.value FROM UNNEST(IFNULL(labels, [])) l WHERE l.key = @label0 LIMIT 1)` (a
  duplicate key would otherwise abort a billed query); net is `SUM(CAST(cost AS NUMERIC) +
  IFNULL((SELECT SUM(CAST(c.amount AS NUMERIC)) FROM UNNEST(IFNULL(credits, [])) c), NUMERIC '0'))`
  (without the `IFNULL` a row with no credits sums to NULL), gross `SUM(CAST(cost AS NUMERIC))`;
  `day` is `DATE(usage_start_time)`, or `DATE_TRUNC(DATE(usage_start_time), MONTH)` for Monthly;
  the partition clause is the gateway's lower bound, one day before `@start`; `@end` is
  `cliEndDay(untilMs)` directly, since `usage_start_time < @end` is already exclusive); `exportRows(reply: unknown, groupBy): CostListPage<CostRow>`
  (cells read by the reply's schema field names; a complete reply with no `rows` is an empty page);
  `encodeCursor` / `decodeCursor` for `{project, jobId, location, pageToken, groupBy}` (base64url
  JSON, each field re-validated on decode with `projectId`, `bqJobId`, `bqLocation` and the
  group schema; a bad cursor, or one whose project is not the call's job project, is an error,
  never a request);
  `registerGcpCostTools(reg, registerWriteTool, deps = { google: googleClient(), now: Date.now })`.
- Tool `gcp_cost_list`: `exportTable`, `jobProjectId` (default the table's project), `sinceMs`,
  `untilMs` (`costWindow`, default 30 days, at most 366; the end is the kit's exclusive end day, as
  Azure's fixed window), `granularity` (`Daily` default), `groupBy` (≤ 2), `basis` (`net` default),
  `maxBytesBilled` (integer, default 10 GiB, at most the ceiling: 100 GiB, or
  `NIMBUS_MCP_GCP_MAX_BYTES_BILLED` when set to a whole number of bytes up to 1 TiB; anything else
  there is an error at call time naming the variable), `cursor`. Without a cursor:
  `tables.get` on the table, then one `POST …/queries` (`timeoutMs: 60000`, `maxResults: 1000`,
  `location` from `tables.get`, request timeout 90 s); with one: one `GET …/queries/{jobId}` with
  its `location`, `pageToken`, `maxResults: 1000` and `timeoutMs: 60000` (90 s), where a 404 reads
  "the query job has expired or was not found; run the query again".
  Returns `{items, nextCursor, skipped}` plus `pending: true` when the job had not finished.

- [ ] **Step 1: Write the failing tests:** the SQL and its parameters for each group and both
  bases, with no caller text in the SQL except the table; `partitionOf` for the three kinds; the
  reply mapping (a NUMERIC string amount, a null group, a bad amount skipped, a missing currency
  `null`); the tool's two-request sequence and body (`useLegacySql: false`, `maximumBytesBilled` as
  a string, `parameterMode: "NAMED"`); Review Focus 1 and 3; a 403 and a 404 read as an access and a
  not-found message naming the table; a midnight `untilMs` excludes its day.
- [ ] **Step 2: Watch them fail.**
- [ ] **Step 3: Implement.** The bytes refusal is a 400 with reason `bytesBilledLimitExceeded` or a
  message matching `/bytes billed/i`.
- [ ] **Step 4: Pass; typecheck.**
- [ ] **Step 5: Commit** `feat(gcp): billing export spend as the cost kit's rows`.

### Task 3: Budget reads

**Files:** Create `connectors/gcp/src/budgets.ts`; modify `cost-tools.ts`; test
`connectors/gcp/test/budgets.test.ts` (fixtures in a plain `gcp-fixtures.ts`).

**Interfaces:**
- Produces: `moneyAmount(m: unknown): number | null` (Review Focus 4); `toBudget(raw): (Budget & { displayName: string | null }) | null`
  (`type: "COST"`; `period` the `calendarPeriod`, or `CUSTOM`; `limit`/`currency` from
  `specifiedAmount`, both `null` for `lastPeriodAmount`; `startDate`/`endDate` from `customPeriod`
  `{year, month, day}`); `budgetPage(reply)`; `etagOf(raw)`.
- Tools: `gcp_budget_list` (`billingAccountId`, `projectId?` as the API's `scope`, `cursor` →
  `pageToken`, `pageSize: 100`) and `gcp_budget_get` (`budget`); a 404 reads "no budget <name>".

- [ ] **Tests first:** the docs' budget shape maps to every field above; a `lastPeriodAmount`
  budget has `limit` and `currency` `null`; `moneyAmount` for `{units: "100"}` (100), `{units:
  "-12", nanos: -500000000}` (-12.5), `{units: "1.5"}` and mixed signs (`null`); a budget with no
  name is skipped and counted; list sends `pageSize=100`, `pageToken` and `scope=projects/<id>`,
  encoded; get's 404. Watch them fail, implement, pass, typecheck.
  Commit `feat(gcp): budget reads in the cost kit's shape`.

### Task 4: Recommender reads

**Files:** Create `connectors/gcp/src/recommender.ts`; modify `cost-tools.ts`; test
`connectors/gcp/test/recommender.test.ts`.

**Interfaces:**
- Produces: `toRecommendation(raw): Recommendation | null` (`id` the name, `provider: "gcp"`,
  `accountId` the project or billing account, `service` the recommender id, `resource`
  `targetResources[0]`, `type` `recommenderSubtype`, `category` `primaryImpact.category`, `saving`
  the negated `costProjection.cost` with `period: "month"` when `duration` is `2592000s` and
  `"year"` for `31536000s`, else amount `null`; `resourcesAffected` the target count; `createdAt`
  `lastRefreshTime`; `status` `stateInfo.state`); `recommendationPage(reply)`.
- Tools: `gcp_cost_recommendation_list` (`parent`: `projects/<id>`, or `billingAccounts/<id>`
  only with `google.cloudbilling.commitment.SpendBasedCommitmentRecommender`, one argument so the
  repo sweeps' seeds cannot give it two parents; plus `location`, `recommender`, `states` (default `["ACTIVE"]`, built into `filter`), `cursor`,
  `pageSize: 50`) and `gcp_recommendation_get` (`recommendation`). The description says listing is
  per recommender and location (zonal ones take a zone, such as `us-central1-a`).

- [ ] **Tests first:** a documentation-shaped recommendation maps to every field above; a cost of
  `{units: "-41", currencyCode: "USD"}` over `2592000s` is a saving of 41 a month; an unknown
  duration gives amount `null`; the list URL is
  `/v1/projects/<p>/locations/<l>/recommenders/<r>/recommendations` with `filter=stateInfo.state =
  ACTIVE` encoded, and two states join with `OR`; a billing-account `parent` with another
  recommender is refused before any request; get's 404. Watch them fail, implement, pass, typecheck.
  Commit `feat(gcp): Recommender cost recommendations in the cost kit's shape`.

### Task 5: Budget writes

**Files:** modify `budgets.ts`, `cost-tools.ts`; test `connectors/gcp/test/budget-writes.test.ts`.

**Interfaces:**
- Produces: `budgetRefusal(args, kind: "create" | "update"): string | undefined`, called by
  `refuseBefore` AND the handler (gateway mode never runs `refuseBefore`): exactly one of
  `amount`+`currency` or `lastPeriodAmount`; `calendarPeriod` and `customPeriod` exclusive; a
  custom end on or after its start (inclusive), a start after 2017-01-01; no two thresholds with
  the same percent and basis; an update must change something, and `currency` alone is not a
  change; `createBudgetBody(args)`; `budgetPatch(current, args):
  { body; updateMask: string }` (only the fields given: `displayName`, `amount`, `thresholdRules`,
  `notificationsRule.monitoringNotificationChannels`; an amount without a currency takes the current
  one, and a current `lastPeriodAmount` makes that a refusal; the body carries the read `etag`
  when it had one, and `etag` is never in `updateMask`); `toMoney(amount, currency)` →
  `{currencyCode, units: string, nanos}`, computed from the amount rounded to nanos so a nanos of
  1,000,000,000 carries into `units`.
- Tools: `gcp_budget_create` (`billingAccountId`, `displayName` 1–60, `amount` > 0 with `currency`,
  or `lastPeriodAmount: true`, `calendarPeriod` (default `MONTH`) or `customPeriod{startDate,
  endDate?}`, `projectNumbers?` (sent as `projects/<number>`; the description says Google takes
  project numbers here), `thresholds` 1–10 of `{percent (0 ≤ p ≤ 1000, sent as p/100), basis (CURRENT_SPEND default | FORECASTED_SPEND)}`,
  `notificationChannels?` ≤ 5) → `{ok, budget}`; `gcp_budget_update` (`budget` and any of
  `displayName`, `amount`, `currency`, `thresholds`, `notificationChannels`) → GET, `PATCH {name}?updateMask=…`
  → `{ok, budget}`; a 409 or 412 reads "the budget changed since it was read; read it again"
  followed by the bounded upstream snippet (Google also uses FAILED_PRECONDITION for other
  preconditions); `notificationChannels: []` clears them; `gcp_budget_delete` (`budget`) →
  `{ok, budget}`, its handler mapping a 404 itself (gateway mode runs no pre-state read).
  `capturePreState` is the GET for update and delete.

- [ ] Tests first, then implement, pass and typecheck, with the gateway-mode test calling each handler with each refused input, and a
  standalone scope test (`billing-account:` for create, `budget:` for update and delete).
  Commit `feat(gcp): budget create, update and delete behind consent`.

### Task 6: Recommendation state writes

**Files:** modify `cost-tools.ts`; test `connectors/gcp/test/recommendation-writes.test.ts`.

- Each of the four tools takes `recommendation` (and `stateMetadata?` for claimed, succeeded and
  failed), GETs it (`capturePreState` is that GET too), refuses in the handler by an allow-list of
  states (dismissed: ACTIVE only; the other three: ACTIVE, CLAIMED, SUCCEEDED, FAILED; the message
  names the current state) and when the reply has no `etag`, then `POST {name}:mark<X>` with the
  read `etag` (and `stateMetadata`), returning `{ok, recommendation, state}` from the reply. A 409
  or 412 reads "the recommendation changed since it was read". Each description says the change
  cannot be undone back to ACTIVE.

- [ ] Tests first, then implement, pass and typecheck: each mark's URL and body, Review Focus 5, `stateMetadata` refused at the schema for a bad key or value, and a standalone scope test.
  Commit `feat(gcp): mark recommendations claimed, succeeded, failed or dismissed behind consent`.

### Task 7: Names, the repo gates, docs and sandbox

- [ ] `bun run sync:tool-names`.
- [ ] `scripts/connector-write-scope.test.ts` `WRITES.gcp`: the seven new cases, with args that pass
  `refuseBefore`.
- [ ] `scripts/connector-tool-contract.test.ts`: `GOOGLE_APPLICATION_CREDENTIALS` unset for the gcp
  surface (so the stubbed gcloud is reached on every machine), and assert that each new tool made
  at least one request; `ARG_OVERRIDES` gcp entry: the new keys'
  values (`billingAccountId`, `budget`, `recommendation`, `parent`, `exportTable`, `location`, `thresholds`,
  `currency`/`amount`, …), avoiding keys with another shape elsewhere.
- [ ] `scripts/cli-argument-guards.test.ts`: the 12 tools in `HTTPS_ONLY`; `GOOGLE_APPLICATION_CREDENTIALS`
  `undefined` in `CALL_ENV` (the token then comes from the stubbed gcloud); `SWEEP_REPLY` gains
  `credential: {access_token, token_expiry}`; seeds for the new keys. The four `gcloud` tools'
  checks unchanged.
- [ ] `connectors/gcp/README.md`: sign-in order, roles, the BigQuery price, the cap and
  `NIMBUS_MCP_GCP_MAX_BYTES_BILLED`, each tool, the
  scope terms, the UNVERIFIED list. `nimbus.extension.json`: the three hosts and a description that
  is not "CLI" only. `ROADMAP.md` step 3. The root README's CLI-credential sentence.
- [ ] `connectors/gcp/test/sandbox.test.ts`: the five reads live, gated on `GCP_SANDBOX_PROJECT`,
  `GCP_SANDBOX_BILLING_ACCOUNT` and `GCP_SANDBOX_EXPORT_TABLE` (the query with a 1 GiB cap).
- [ ] `bun run check` (or its parts, said so). Commits `test(gcp): …` and `docs(gcp): …`.
