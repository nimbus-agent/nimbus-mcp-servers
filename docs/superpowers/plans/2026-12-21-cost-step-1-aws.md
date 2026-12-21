# Cost step 1 — AWS cost reads and writes — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The existing `aws` connector reads AWS spend, budgets, cost anomalies, cost-allocation tags
and Cost Optimization Hub recommendations in the cost kit's shapes, and writes budgets, anomaly
monitors, anomaly subscriptions and cost-allocation tag status behind the consent gate.

**Architecture:** One new budget shape in `shared/cost-kit.ts`. Pure converters, one file per AWS
service, under `connectors/aws/src/` (`cost-explorer.ts`, `budgets.ts`, `cost-hub.ts`), each tested
on documentation-shaped replies. The 18 tools are registered by `registerAwsCostTools` in
`connectors/aws/src/cost-tools.ts`, which `registerAwsTools` calls with its two registrars, so
`tools.ts` stays small. Every JSON structure reaches the CLI as a `file://` in a scratch directory
the tool removes, never as an argument.

**Tech Stack:** Bun, TypeScript strict, zod, the `aws` CLI v2 through `shared/run-cli-json.ts`,
Biome.

**Spec:** `docs/superpowers/specs/2026-12-20-cost-connectors-design.md` (step 1 row; Goals; Anti-goals;
Constraints).

## Global Constraints

- CLAUDE.md non-negotiables: every mutating tool through `createWriteToolRegistrar`; credentials from
  `process.env` only; no `any`; LF; no backslashes in Bash heredocs (use Write/Edit).
- Every caller value that reaches the CLI goes through `awsCliArg` (or a narrower schema built on
  it); a JSON document reaches the CLI as `file://<scratch path>`, written with mode `0o600` and flag
  `wx`, and the scratch directory is removed however the call ends.
- "A guessed number" is an anti-goal: a malformed amount is dropped and counted in `skipped`, never
  coerced; a missing currency is `null`, never assumed USD.
- "A surprise bill" is an anti-goal: Cost Explorer charges USD 0.01 per paginated request. Every
  Cost Explorer read says so in its description and makes exactly one request per call: it never
  pages on its own; it returns `nextCursor`.
- Reply shapes come from the AWS documentation (`docs check` below) and are marked UNVERIFIED in the
  README until a live account confirms them; the connector's sandbox test covers the reads.
- No new connector: the count pinned in `scripts/connector-gates.test.ts` does not change.
- After the tools exist: `bun run sync:tool-names`. Each new tool's registrar is checked by hand.
- `bun run check` must pass; where its lint step fails on the untracked `.claude/worktrees/`
  configs, run `bunx biome check --error-on-warnings connectors shared standalone scripts biome.json
  package.json tsconfig.json` and the remaining gates by hand, and say so.
- Ships its writes before the gateway's write rulings (owner, 2026-12-20).

## Docs check (2026-12-21)

From the AWS CLI v2 and Cost Management API references (each fact was read from the page; the
research notes are in the session that wrote this plan):

- Cost Explorer (`ce`) and Cost Optimization Hub (`cost-optimization-hub`) have one endpoint, in
  `us-east-1`; Budgets is global. The tools pass `--region us-east-1` to `ce` and
  `cost-optimization-hub` (commercial partition; stated in the README).
- `ce get-cost-and-usage`: `--time-period Start=YYYY-MM-DD,End=YYYY-MM-DD` (End exclusive),
  `--granularity DAILY|MONTHLY`, `--metrics <one>`, `--group-by` up to two `{Type, Key}` with
  `Type` `DIMENSION|TAG|COST_CATEGORY`, `--filter` JSON only, `--next-page-token`/`NextPageToken`,
  no page size. Reply `ResultsByTime[] {TimePeriod{Start,End}, Total{<metric>{Amount,Unit}},
  Groups[{Keys[], Metrics{<metric>{Amount,Unit}}}], Estimated}`; `Amount` is a string; a TAG group
  key is `<key>$<value>` (empty value = untagged); with a group-by, `Total` is `{}`. History: the
  current month plus 13 (multi-year is monthly only).
- `ce get-anomalies`: `--date-interval StartDate=…,EndDate=…`, `--monitor-arn`, `--feedback
  YES|NO|PLANNED_ACTIVITY`; CLI auto-paginates, so the tools pass `--max-items` and
  `--starting-token` and read `NextToken`. Anomalies are kept 90 days.
- `ce get-anomaly-monitors` / `get-anomaly-subscriptions`, `create-/update-/delete-anomaly-monitor`
  (update changes the name only), `create-/update-/delete-anomaly-subscription` (`Frequency
  DAILY|IMMEDIATE|WEEKLY`; IMMEDIATE notifies SNS, DAILY/WEEKLY email; `ThresholdExpression` with
  `ANOMALY_TOTAL_IMPACT_ABSOLUTE|_PERCENTAGE`, match option `GREATER_THAN_OR_EQUAL`, values as
  strings; up to 10 email subscribers or 1 SNS topic). Monitors: DIMENSIONAL with
  `MonitorDimension` `SERVICE|LINKED_ACCOUNT|TAG|COST_CATEGORY` (TAG and COST_CATEGORY take a
  `MonitorSpecification` key), or CUSTOM with up to 10 linked accounts.
- `ce list-cost-allocation-tags` (`--status`, `--type`), `ce update-cost-allocation-tags-status`
  (1–20 `{TagKey, Status: Active|Inactive}`, reply `Errors[] {TagKey, Code, Message}`).
- `budgets describe-budgets|describe-budget|create-budget|update-budget|delete-budget`: every call
  takes `--account-id` (12 digits); names are 1–100 characters without `:` or `\`; `BudgetLimit
  {Amount (string), Unit}`; `TimeUnit DAILY|WEEKLY|MONTHLY|QUARTERLY|ANNUALLY|CUSTOM`;
  `BudgetType COST|USAGE|RI_*|SAVINGS_PLANS_*`; `CalculatedSpend {ActualSpend, ForecastedSpend}`;
  update replaces the whole budget except its name and spend; up to 5 notifications of up to 10
  email subscribers; `DuplicateRecordException`, `NotFoundException`.
- `cost-optimization-hub list-recommendations` (camelCase: `--filter` JSON, auto-paginated, items
  `{recommendationId, accountId, region, resourceId, resourceArn, currentResourceType, actionType,
  estimatedMonthlySavings (number), currencyCode, implementationEffort, lastRefreshTimestamp,
  source, …}`). Requires the account to have opted in to Cost Optimization Hub.

Not confirmed by the docs, decided here: the account id comes from `AWS_ACCOUNT_ID` when set, else
`aws sts get-caller-identity`; Budgets `Metrics` casing and the CLI's timestamp rendering are not
relied on (the tools never send `Metrics`, and read dates through `utcDay`).

## Review Focus

1. A Cost Explorer reply whose `Amount` is `""`, `"NaN"` or missing: the row is skipped and counted,
   never 0 — test in Task 2.
2. A TAG group key with an empty value (`team$`): the group value is `null` (untagged), and a value
   holding `$` (`team$a$b`) keeps everything after the FIRST `$` — test in Task 2.
3. A usage metric (`UsageQuantity`, unit `N/A` or `Hrs`): `currency` is `null` and the unit is kept
   in `attributes.unit`, never read as a currency — test in Task 2.
4. A budget name or tag key carrying `file://`, a leading `-`, `:` or `\`: refused by the schema
   before any spawn, so the consent prompt is never shown for it — tests in Tasks 6 and 8.
5. A write whose CLI call fails: the scratch directory holding the JSON document is still removed —
   test in Task 6.

---

### Task 1: The budget shape in the cost kit

**Files:**
- Modify: `shared/cost-kit.ts`
- Test: `shared/cost-kit.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface Budget {
    readonly name: string;
    readonly type: string | null;          // vendor's budget type, verbatim (COST, USAGE, ...)
    readonly period: string | null;        // vendor's period, verbatim (MONTHLY, QUARTERLY, ...)
    readonly limit: number | null;
    readonly unit: string | null;          // the limit's unit, verbatim
    readonly currency: string | null;      // currencyOrNull(unit)
    readonly actualSpend: number | null;
    readonly forecastedSpend: number | null;
    readonly startDate: string | null;     // YYYY-MM-DD, utcDay
    readonly endDate: string | null;
  }
  export function cliDay(ms: number): string;      // YYYY-MM-DD of ms, UTC
  export function cliEndDay(ms: number): string;   // exclusive end day: ms's day, or the next day when ms is past midnight
  ```

- [ ] **Step 1: Write the failing tests** — `cliDay(Date.UTC(2026,11,21,15))` is `"2026-12-21"`;
  `cliEndDay(Date.UTC(2026,11,21))` is `"2026-12-21"`; `cliEndDay(Date.UTC(2026,11,21,0,0,0,1))`
  is `"2026-12-22"`. (The `Budget` interface is exercised by Task 4's tests.)
- [ ] **Step 2: Run** `bun test shared/cost-kit.test.ts` — Expected: FAIL, `cliDay` not exported.
- [ ] **Step 3: Implement** both in `shared/cost-kit.ts`, and the `Budget` interface with a doc
  comment naming its rule (no number is guessed; the unit is kept verbatim; `currency` only when the
  unit is three letters).
- [ ] **Step 4: Run** the same — Expected: PASS.
- [ ] **Step 5: Commit** `feat(cost): a budget shape and exclusive end-day helpers in the cost kit`.

### Task 2: Cost Explorer spend as cost rows (`aws_cost_list`)

**Files:**
- Create: `connectors/aws/src/cost-explorer.ts`, `connectors/aws/src/cost-tools.ts`
- Modify: `connectors/aws/src/tools.ts` (call `registerAwsCostTools(server, reg, registerWriteTool)`;
  scope kinds gain `budget`, `anomaly-monitor`, `anomaly-subscription`, `cost-allocation-tag`)
- Test: `connectors/aws/test/cost-explorer.test.ts`, `connectors/aws/test/cost-tools.test.ts`

**Interfaces:**
- Produces:
  ```ts
  // cost-explorer.ts
  export const CE_METRICS = ["UnblendedCost","AmortizedCost","BlendedCost","NetUnblendedCost","NetAmortizedCost","UsageQuantity","NormalizedUsageAmount"] as const;
  export type CeGroupBy = { readonly type: "DIMENSION" | "TAG" | "COST_CATEGORY"; readonly key: string };
  export function ceGroupName(g: CeGroupBy): string;   // DIMENSION -> key verbatim; TAG -> "tag:<key>"; COST_CATEGORY -> "cost_category:<key>"
  export function ceCostRows(reply: unknown, metric: string, groupBy: readonly CeGroupBy[]): CostListPage<CostRow>;
  // cost-tools.ts
  export function registerAwsCostTools(deps: AwsCostToolDeps): void;
  export interface AwsCostToolDeps {
    readonly reg: ZodToolRegistrar;               // the read registrar tools.ts already builds
    readonly registerWriteTool: WriteToolRegistrar;
    readonly run: (args: readonly string[]) => Promise<unknown>;   // aws <args> --output json, parsed
    readonly runOk: (args: readonly string[]) => Promise<void>;
    readonly now: () => number;
  }
  ```
- Rows: one per `ResultsByTime[]` × group (or one per period from `Total` with `groups: []` when
  there is no group-by). `date` = `utcDay(TimePeriod.Start)`; `amount` = `strictNumber(Amount)`,
  else skipped; `currency` = `currencyOrNull(Unit)`; `attributes` = `{ end: TimePeriod.End,
  estimated: "true"|"false", unit }` (`unit` only when it is not a currency). A TAG key splits at
  the first `$`; an empty remainder is `null`.
- Tool `aws_cost_list`: `{ sinceMs?, untilMs?, granularity: "DAILY"|"MONTHLY" = "DAILY", metric:
  CE_METRICS = "UnblendedCost", groupBy?: CeGroupBy[] (max 2, key via awsCliArg), services?:
  awsCliArg[] (max 10, a `Dimensions SERVICE EQUALS` filter, sent as file://), cursor?: awsCliArg }`.
  Window: `costWindow(…, { defaultDays: 30, maxDays: 400 })`, sent as `Start=cliDay(start)`,
  `End=cliEndDay(end)`. Argv: `ce get-cost-and-usage --region us-east-1 --time-period … --granularity
  … --metrics … [--group-by Type=…,Key=…]… [--filter file://…] [--next-page-token …]`. Reply
  `{items, nextCursor: NextPageToken ?? null, skipped}`. Description starts: "One Cost Explorer
  request (AWS charges USD 0.01 per request); never pages on its own — pass nextCursor back for the
  next page."

- [ ] **Step 1: Write the failing converter tests** (`cost-explorer.test.ts`) on documentation-shaped
  replies: grouped by `SERVICE` and `TAG team` (two groups, names `SERVICE`, `tag:team`); no
  group-by (from `Total`); the three Review Focus 1–3 cases; `Estimated` carried; a period whose
  `Start` does not parse is skipped.
- [ ] **Step 2: Run** `bun test connectors/aws/test/cost-explorer.test.ts` — Expected: FAIL (module
  missing).
- [ ] **Step 3: Implement** `cost-explorer.ts`.
- [ ] **Step 4: Write the failing tool tests** (`cost-tools.test.ts`, gateway mode, `stubSpawn`): the
  exact argv for a grouped call; one spawn per call even when the reply has `NextPageToken`; the
  filter file holds the services and is gone after the call (`onSpawn` reads it); `groupBy` of 3 is
  refused; a reversed window is refused before any spawn.
- [ ] **Step 5: Implement** `cost-tools.ts` with `aws_cost_list`, and wire it into `tools.ts`.
- [ ] **Step 6: Run** `bun test connectors/aws` — Expected: PASS.
- [ ] **Step 7: Commit** `feat(aws): aws_cost_list, Cost Explorer spend as cost-kit rows`.

### Task 3: Anomaly reads

**Files:**
- Modify: `connectors/aws/src/cost-explorer.ts`, `connectors/aws/src/cost-tools.ts`
- Test: `connectors/aws/test/cost-explorer.test.ts`, `connectors/aws/test/cost-tools.test.ts`

**Interfaces:**
- Produces: `ceAnomaly(raw: unknown): CeAnomaly | null`, `ceMonitor(raw: unknown): CeMonitor | null`,
  `ceSubscription(raw: unknown): CeSubscription | null`, where
  ```ts
  interface CeAnomaly { id: string; startDate: string|null; endDate: string|null; monitorArn: string|null;
    dimensionValue: string|null; feedback: string|null; score: { max: number|null; current: number|null };
    impact: { total: number|null; actual: number|null; expected: number|null; percentage: number|null; max: number|null };
    rootCauses: { service: string|null; region: string|null; linkedAccount: string|null; usageType: string|null; contribution: number|null }[] }
  interface CeMonitor { arn: string; name: string|null; type: string|null; dimension: string|null;
    specification: unknown; createdAt: string|null; lastEvaluatedAt: string|null }
  interface CeSubscription { arn: string; name: string|null; frequency: string|null; monitorArns: string[];
    subscribers: { address: string; type: string|null; status: string|null }[]; thresholdExpression: unknown }
  ```
  A record without its id/ARN is skipped and counted.
- Tools: `aws_cost_anomaly_list { sinceMs?, untilMs?, monitorArn?, feedback?, limit 1..100 = 50,
  cursor? }` (window `defaultDays: 30, maxDays: 90`; `--date-interval StartDate=…,EndDate=…`;
  `--max-items`, `--starting-token`); `aws_cost_anomaly_monitor_list { limit, cursor? }`;
  `aws_cost_anomaly_subscription_list { monitorArn?, limit, cursor? }`. Each returns
  `{items, nextCursor: NextToken ?? null, skipped}` and says it is one Cost Explorer request (USD 0.01).

- [ ] **Step 1: Write the failing converter tests** from the documented `Anomaly`, `AnomalyMonitor`
  and `AnomalySubscription` examples, plus a record without an id.
- [ ] **Step 2: Run** — Expected: FAIL. **Step 3: Implement.** **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Write the failing tool tests** (argv including `--max-items 50` and
  `--starting-token`; `NextToken` → `nextCursor`), **implement**, **run** `bun test connectors/aws` —
  PASS.
- [ ] **Step 6: Commit** `feat(aws): read cost anomalies, anomaly monitors and subscriptions`.

### Task 4: Budget reads and the account id

**Files:**
- Create: `connectors/aws/src/budgets.ts`
- Modify: `connectors/aws/src/cost-tools.ts`
- Test: `connectors/aws/test/budgets.test.ts`, `connectors/aws/test/cost-tools.test.ts`

**Interfaces:**
- Produces: `awsBudget(raw: unknown): Budget | null` (name required; limit `strictNumber`; spend
  `strictNumber(CalculatedSpend.ActualSpend.Amount)`), `budgetName` (zod: `awsCliArg`, 1–100, no
  `:` or `\`, no `/action/`), `accountId(deps): Promise<string>` (`AWS_ACCOUNT_ID` if it is 12
  digits, else `sts get-caller-identity` `Account`, cached per process; anything else throws
  "could not determine the AWS account id").
- Tools: `aws_budget_list { limit 1..100 = 50, cursor? }` → `CostListPage<Budget>` (`--max-items`,
  `--starting-token`, `NextToken`); `aws_budget_get { name: budgetName }` → `Budget`, a
  `NotFoundException` is "budget not found". `aws_budget_get` is the before-state of the budget
  writes.

- [ ] **Step 1: Failing tests** for `awsBudget` (a COST budget; a USAGE budget in `GB`: currency
  null, unit `GB`; a non-numeric limit → `limit: null`, not dropped; no name → null), for
  `accountId` (env used without a spawn; a malformed env falls back to sts; the cache spawns sts
  once), and for the two tools' argv.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** `bun test connectors/aws` — PASS.
- [ ] **Step 5: Commit** `feat(aws): read budgets in the cost kit's budget shape`.

### Task 5: Cost Optimization Hub recommendations and cost-allocation tags

**Files:**
- Create: `connectors/aws/src/cost-hub.ts`
- Modify: `connectors/aws/src/cost-explorer.ts` (`ceCostAllocationTag`), `connectors/aws/src/cost-tools.ts`
- Test: `connectors/aws/test/cost-hub.test.ts`, `connectors/aws/test/cost-tools.test.ts`

**Interfaces:**
- Produces: `cohRecommendation(raw: unknown): Recommendation | null` — `id` = `recommendationId`
  (required), `provider: "aws"`, `accountId`, `service` = `currentResourceType`, `resource` =
  `resourceArn ?? resourceId`, `description` = `"<actionType> <currentResourceType> → <recommendedResourceType>"`
  when both types are present, else the action type, `type` = `actionType`, `category` = `source`,
  `saving` = `{ finiteNumber(estimatedMonthlySavings), "month", currencyOrNull(currencyCode) }`,
  `resourcesAffected: 1`, `createdAt` = `lastRefreshTimestamp` as text, `documentationUrl: null`,
  `status: null`. `ceCostAllocationTag(raw)` → `{ key, type, status, lastUpdatedDate, lastUsedDate }`.
- Tools: `aws_cost_recommendation_list { actionTypes?, resourceTypes?, regions?, accountIds?
  (12 digits), limit 1..100 = 50, cursor? }` (filter as `file://`, `--region us-east-1`; a reply
  mentioning opt-in or enrollment is rethrown as "Cost Optimization Hub is not enabled for this
  account: opt in first"); `aws_cost_allocation_tag_list { status?: "Active"|"Inactive", type?:
  "AWSGenerated"|"UserDefined", limit, cursor? }`.

- [ ] **Step 1: Failing tests** for both converters (documented item; no id → skipped; a string
  saving → `amount: null`), and for the two tools' argv and the opt-in message.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** `bun test connectors/aws` — PASS.
- [ ] **Step 5: Commit** `feat(aws): Cost Optimization Hub recommendations and cost-allocation tags`.

### Task 6: Budget writes

**Files:**
- Modify: `connectors/aws/src/budgets.ts`, `connectors/aws/src/cost-tools.ts`
- Test: `connectors/aws/test/budgets.test.ts`, `connectors/aws/test/cost-tools.test.ts`

**Interfaces:**
- Consumes: `budgetName`, `accountId`, `awsBudget` (Task 4).
- Produces: `withScratchJson(files: Record<string, unknown>, fn: (paths) => Promise<T>): Promise<T>`
  in `cost-tools.ts` (mkdtemp `nimbus-aws-cost-`, `0o600` + `wx`, `rmSync` in `finally`);
  `budgetDocument(input): Record<string, unknown>` (`BudgetName`, `BudgetType: "COST"`, `TimeUnit`,
  `BudgetLimit {Amount: String(amount), Unit: currency}`); `notificationsDocument(alerts)`;
  `updatedBudgetDocument(current: unknown, change): Record<string, unknown>` — keeps only the input
  fields of the current budget (`BudgetName`, `BudgetType`, `TimeUnit`, `TimePeriod`, `BudgetLimit`
  or `PlannedBudgetLimits`, `CostFilters`+`CostTypes` or `FilterExpression`+`Metrics`,
  `AutoAdjustData`, `BillingViewArn`) and applies `amount` / `timeUnit`; refuses to set `amount` on
  a budget with `PlannedBudgetLimits`.
- Tools (each `registerWriteTool`, `scopeTargetOf: { kind: "budget", value: name }`):
  - `aws_budget_create { name, amount (> 0, finite), currency (/^[A-Z]{3}$/, required — never
    assumed), timeUnit: "DAILY"|"MONTHLY"|"QUARTERLY"|"ANNUALLY" = "MONTHLY", alerts?: { type:
    "ACTUAL"|"FORECASTED", thresholdPercent (0 < x ≤ 1000), emails: email[] (1..10) }[] (max 5) }`
    — `mutates: "aws.budget.create"`, `recoverable: true` (inverse: `aws_budget_delete`).
  - `aws_budget_update { name, amount?, timeUnit? }` (at least one) — reads the budget
    (`describe-budget`), writes the merged document; `mutates: "aws.budget.update"`,
    `recoverable: true`, `capturePreState` = the `Budget` read.
  - `aws_budget_delete { name }` — `mutates: "aws.budget.delete"`, `recoverable: false`,
    `capturePreState` = the raw budget from `describe-budget` (enough to recreate it).
  - `refuseBefore`: none needed beyond the schemas.

- [ ] **Step 1: Failing tests**: the three documents (exact JSON); `updatedBudgetDocument` drops
  `CalculatedSpend`, `LastUpdatedTime`, `HealthStatus` and keeps filters; refuses amount over
  planned limits. Tool tests: create's argv names `--budget file://…` and
  `--notifications-with-subscribers file://…` and the files hold the documents (read in `onSpawn`);
  a failing CLI (`exitCode: 255`) still leaves no `nimbus-aws-cost-` directory (Review Focus 5);
  `file://x`, `-x`, `a:b` and `a\b` names are refused by the schema (Review Focus 4); in standalone
  mode each of the three asks for consent (`approvedStandaloneWrite`) and is refused without
  `NIMBUS_MCP_AWS_WRITE_SCOPE=budget:<name>`.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** `bun test connectors/aws` — PASS.
- [ ] **Step 5: Commit** `feat(aws): create, update and delete budgets, behind consent`.

### Task 7: Anomaly monitor and subscription writes

**Files:**
- Modify: `connectors/aws/src/cost-explorer.ts`, `connectors/aws/src/cost-tools.ts`
- Test: `connectors/aws/test/cost-explorer.test.ts`, `connectors/aws/test/cost-tools.test.ts`

**Interfaces:**
- Consumes: `withScratchJson` (Task 6), `ceMonitor`, `ceSubscription` (Task 3).
- Produces: `monitorDocument(input)`, `subscriptionDocument(input)`, `thresholdExpression({
  absolute?, percent? })` (both → `And` of the two; values as strings; at least one required).
- Schemas: `monitorArn` / `subscriptionArn` = `awsCliArg` with the documented ARN pattern
  `^arn:aws[-a-z0-9]*:ce::\d{12}:anomaly(monitor|subscription)/[-a-zA-Z0-9]+$`; `email`; `snsTopicArn`
  (`^arn:aws[-a-zA-Z]*:sns:[a-z0-9-]+:\d{12}:[\w-]{1,256}(\.fifo)?$`).
- Tools (scope: create by `{ kind, value: name }`, update and delete by `{ kind, value: arn }`; the
  README says so):
  - `aws_cost_anomaly_monitor_create { name, dimension: "SERVICE"|"LINKED_ACCOUNT"|"TAG"|"COST_CATEGORY"
    | null, key? (TAG/COST_CATEGORY), linkedAccounts? (CUSTOM, 1..10) }` — exactly one of a
    dimension or `linkedAccounts`; `mutates: "aws.cost.anomaly_monitor.create"`, `recoverable: true`.
  - `aws_cost_anomaly_monitor_update { monitorArn, name }` — `recoverable: true`, pre-state = the monitor.
  - `aws_cost_anomaly_monitor_delete { monitorArn }` — `recoverable: false`, pre-state = the monitor.
  - `aws_cost_anomaly_subscription_create { name, monitorArns (1..10), frequency, emails? (1..10) |
    snsTopicArn?, thresholdAbsolute?, thresholdPercent? }` — `IMMEDIATE` requires `snsTopicArn`,
    `DAILY`/`WEEKLY` require `emails` (a `refuseBefore` and the same check in the handler);
    `recoverable: true`.
  - `aws_cost_anomaly_subscription_update { subscriptionArn, name?, frequency?, monitorArns?,
    emails? | snsTopicArn?, thresholdAbsolute?, thresholdPercent? }` — only the given fields are sent
    (`--subscribers file://`, `--threshold-expression file://`); `recoverable: true`, pre-state =
    the subscription.
  - `aws_cost_anomaly_subscription_delete { subscriptionArn }` — `recoverable: false`, pre-state.

- [ ] **Step 1: Failing tests**: the documents (exact JSON for a SERVICE monitor, a TAG monitor, a
  CUSTOM monitor, a subscription with both thresholds); argv per tool; the frequency/subscriber
  pairing refused before consent; consent and scope in standalone mode for one create and one delete.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** `bun test connectors/aws` — PASS.
- [ ] **Step 5: Commit** `feat(aws): anomaly monitor and subscription writes, behind consent`.

### Task 8: Cost-allocation tag activation

**Files:**
- Modify: `connectors/aws/src/cost-tools.ts`
- Test: `connectors/aws/test/cost-tools.test.ts`

**Interfaces:**
- Tool `aws_cost_allocation_tag_update { tags: { key: tagKey, status: "Active"|"Inactive" }[] (1..20,
  keys unique) }` — `tagKey` = `awsCliArg`, 1–128, no leading `aws:` refusal needed (AWS-generated
  keys may be activated); document as `file://`; `mutates: "aws.cost.allocation_tag.update"`,
  `recoverable: true` (inverse: the opposite status), `scopeTargetsOf` = each key as
  `{ kind: "cost-allocation-tag", value: key }`. Reply `{ ok: true, errors: [{key, code, message}] }`
  from the reply's `Errors`.

- [ ] **Step 1: Failing tests**: duplicate keys refused; 21 tags refused; a `file://` key refused
  (Review Focus 4); the document; `Errors` carried; standalone scope needs every key.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** `bun test connectors/aws` — PASS.
- [ ] **Step 5: Commit** `feat(aws): activate and deactivate cost-allocation tags, behind consent`.

### Task 9: Names, docs, sandbox and the gates

**Files:**
- Modify: `connectors/aws/src/tools.ts` (`AWS_TOOL_NAMES`, via `bun run sync:tool-names`),
  `connectors/aws/README.md`, `connectors/aws/nimbus.extension.json` (description, `hitlRequired`
  if it lists writes), `connectors/aws/test/sandbox.test.ts`, `ROADMAP.md` (step 1 ticked),
  `docs/architecture.md` (the budget shape beside the cost kit paragraph)
- Test: the whole suite

- [ ] **Step 1:** `bun run sync:tool-names` — Expected: `AWS_TOOL_NAMES` gains the 18 tools.
- [ ] **Step 2:** README: the cost tools table (8 reads, 10 writes), the us-east-1 note, the Cost
  Explorer charge, the account id rule, the new scope kinds and how create versus update/delete are
  scoped, UNVERIFIED shapes; manifest description.
- [ ] **Step 3:** Sandbox: one read each of `aws_cost_list` (a 2-day window, one request),
  `aws_budget_list` and `aws_cost_anomaly_monitor_list`, skipped without AWS credentials as the
  existing sandbox does.
- [ ] **Step 4:** Hand check of every new tool's registrar (10 writes through `registerWriteTool`,
  8 reads through `reg`); then the gates: Biome, `bun run typecheck`, the four audits,
  `env -u JIRA_EMAIL -u JIRA_API_TOKEN bun test` — Expected: all pass.
- [ ] **Step 5: Commit** `docs(aws): the cost tools in the README, manifest, roadmap and architecture`.
