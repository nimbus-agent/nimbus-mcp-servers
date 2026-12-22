# Cost step 4 — Vantage budgets and anomaly alerts — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The `vantage` connector reads budgets and cost anomaly alerts, and creates, updates and
deletes budgets behind the consent gate. These are its first writes.

**Architecture:** `server.ts` moves from `runReadOnlyMcpConnector` to `createConnectorServer`, and
`registerVantageTools(server)` builds the read registrar and a `createWriteToolRegistrar` (scope env
`NIMBUS_MCP_VANTAGE_WRITE_SCOPE`, kinds `budget` and `workspace`). Writes go through the shared
`createJsonSender` over the existing `vantageFetch`, so they keep the 429 handling and refuse any
redirect. Pure converters in `budget.ts` and `anomaly-alert.ts` are tested on spec-shaped replies.
The four existing tools keep their names, schemas and descriptions; a definition change would
suspend an approved tool in the gateway (V97).

**Tech Stack:** Bun, TypeScript strict, zod, Biome. No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-20-cost-connectors-design.md` (step 4 row; Goals;
Anti-goals; Constraints).

**Reviewed:** Antigravity, 2026-12-21. All its findings are folded in, and two take a simpler form:
amounts go through the kit's `strictNumber`, which the connector's other mappers already use,
rather than a new parser; and a 429 on a write keeps the existing rate-limit wording, since it is a
rejection before the write runs. A second Antigravity review found no Critical issue; its three
Important and six Minor findings are folded in.

**Owner rulings (2026-12-21), which narrow the spec's step 4 row:**
- Anomaly alerts are reads only (list, get). The status write waits until a sandbox run with a
  real token confirms the status values, which Vantage's spec does not enumerate.
- Cost report create and update are dropped: a cost report is a saved view, not a cost object.

## Global Constraints

- CLAUDE.md non-negotiables: every mutating tool goes through `createWriteToolRegistrar`;
  credentials come from `process.env` only (`VANTAGE_API_TOKEN`); no `any`; LF; no backslashes in
  Bash heredocs (use Write/Edit).
- **Host:** `api.vantage.sh` only (already declared). A next page is a page number the model hands
  back (`PAGE_CURSOR`), never a URL. `links.next` is read for presence only, never fetched.
- **Model-chosen path values** (a budget or alert token) are checked at the schema with
  `TOKEN = /^[A-Za-z0-9_-]{1,64}$/` and `encodeURIComponent`-encoded.
- **"A guessed number" is an anti-goal.** Vantage returns amounts as strings. They are read with
  the kit's `strictNumber`, as `cost-row.ts` and `recommendation.ts` already do. A string that does
  not spell a finite number is `null`, never coerced.
- **Writes:** `POST /budgets` → 201, `PUT /budgets/{token}` → 200 (top-level fields omitted are
  left as they are), `DELETE /budgets/{token}` → 204. There is no idempotency key, so a write is
  never retried. A redirect on a write is an error saying the write may or may not have been
  applied, which the sender already does. A 429 is the existing rate-limit error: Vantage refused
  the request before running it.
- **A write never throws after a 2xx.** The sender returns `{}` for an empty or non-JSON 2xx body,
  so that a non-idempotent write is not retried. A create or update then returns
  `{ok: true, budget: vantageBudget(raw, today)}`, where `budget` may be `null`. A get whose
  converter returns `null` throws "Vantage returned no readable budget <token>", or the same
  wording for an alert.
- **Status detection.** The shared getter and sender throw plain `Error`s that start
  `Vantage <status>:` or `Vantage <METHOD> <path> <status>:`. One helper,
  `vantageStatus(err): number | undefined`, reads the status with the anchored
  `^Vantage (?:[A-Z]+ \S+ )?(\d{3}):`, so a 500 whose body contains "403" is never misread.
- **Token scope:** a write needs a Vantage token with the Write scope. A 403 on a write (by
  `vantageStatus`) reads
  "Vantage refused the write (403): the API token needs the Write scope, or access to this
  workspace", followed by the bounded upstream snippet.
- Reply shapes come from Vantage's OpenAPI file (`https://api.vantage.sh/v2/oas_v3.json`, docs
  check below). Anything not confirmed live is marked UNVERIFIED in the README, and the sandbox
  test covers the four reads.
- No new connector: the count in `scripts/connector-gates.test.ts` does not change.
- After the tools exist: run `bun run sync:tool-names`, and check each new tool's registrar by hand.
- `bun run check`. Where Biome stops on `.claude/worktrees/` configs, run its parts by hand and
  say so.
- The writes ship before the gateway's write rulings (owner, 2026-12-20).

## Review Focus

1. A budget token holding `/`, `..`, `?`, `%2F` or a space: refused at the schema, before any
   request, in both modes — Task 3.
2. An amount string of `"12,50"`, `"abc"` or `""`: the field is `null` and the budget or alert is
   still returned; `"-0.50"` is -0.5 — Tasks 1 and 2.
3. A write answered 403 (a read-only token): the error names the Write scope; a write answered
   429: the rate-limit error, with no retry and no second request — Task 3.
4. Each of these is refused before any request. The schema refuses a period date of
   `2026-02-30` and `periods: []` (the consent kit parses the schema before anything else runs).
   `budgetRefusal`, called by `refuseBefore` AND by the handler (gateway mode runs no
   `refuseBefore`), refuses the rest:
   - an update with only `budgetToken`;
   - a create whose periods overlap (including two that share a day, or that are given unsorted)
     or end before they start;
   - a create with no workspace.
   — Task 3.
5. A budget with no periods, with only past periods, or with an open-ended current period: the
   kit `limit`, `startDate` and `endDate` come from the period chosen by the rule in Task 1,
   or are `null` — Task 1.

## Docs check (2026-12-21)

From the OpenAPI file and `docs.vantage.sh/api/{authentication,errors,pagination,rate_limiting}`:

- `GET /budgets?page&limit(≤1000)&workspace_token` → `{links, budgets[]}`.
  `GET /budgets/{budget_token}?include_performance=true`.
- A budget is `{token, name, type: cost|usage, unit, workspace_token, cost_report_token,
  created_at, child_budget_tokens[], period_cadence{starts_at, interval_count, interval_unit:
  day|week|month|year}, periods[]{start_at, end_at, amount}, performance[]{date, actual, amount}}`.
  Response amounts are strings.
- `POST /budgets`: `name` (required), `workspace_token`, `cost_report_token`, `type`, `unit`,
  `period_cadence`, `periods[]{start_at (required), end_at, amount (required, number)}`.
  `child_budget_tokens` is out of scope.
- `PUT /budgets/{token}`: the same fields, all optional, minus `workspace_token`. Changing
  `period_cadence` after creation is rejected. The spec does not say whether `periods` replaces the
  list or merges into it (UNVERIFIED).
- `GET /anomaly_alerts?page&limit(≤1000)&start_date&end_date&provider&service&cost_report_token` →
  `{links, anomaly_alerts[]}`; `GET /anomaly_alerts/{token}`. An alert is `{token, created_at,
  alerted_at, category, service, provider, amount, previous_amount, seven_day_average, status,
  feedback, resources[], cost_report_token}`, all strings.
- Errors: `{errors: [string]}`; 401, 403, 404, 422, 429. Limits: 10,000 requests an hour.
  Cost Report endpoints allow 5 per 5 s, but budgets and alerts are not listed there.

## Tools

| Tool | Request | Result |
| --- | --- | --- |
| `vantage_budget_list` | `GET /budgets?limit&page[&workspace_token]` | `{items: VantageBudget[], nextCursor, skipped}` |
| `vantage_budget_get` | `GET /budgets/{budgetToken}?include_performance=true` | `VantageBudget` |
| `vantage_anomaly_alert_list` | `GET /anomaly_alerts?limit&page[&start_date&end_date&provider&service&cost_report_token]` | `{items: VantageAnomalyAlert[], nextCursor, skipped}` |
| `vantage_anomaly_alert_get` | `GET /anomaly_alerts/{alertToken}` | `VantageAnomalyAlert` |
| `vantage_budget_create` | `POST /budgets` | `{ok: true, budget: VantageBudget \| null}` |
| `vantage_budget_update` | `PUT /budgets/{budgetToken}` | `{ok: true, budget: VantageBudget \| null}` |
| `vantage_budget_delete` | `DELETE /budgets/{budgetToken}` | `{ok: true, budgetToken}` |

In standalone mode, update and delete first run a `GET /budgets/{budgetToken}` as `capturePreState`.
It is sent without `include_performance`, so no time series reaches the audit log, and its result
is narrowed with `asRecord(raw) ?? {}`. Gateway mode runs no pre-state read, and a failed one is
not fatal in standalone mode.

Mutates: `vantage.budget.create`, `vantage.budget.update`, `vantage.budget.delete`.

Scope targets:
- `create`: `workspace:<workspaceToken>`, taken from the argument or else
  `VANTAGE_WORKSPACE_TOKEN`. `scopeTargetOf` never throws: with neither, its value is `""`, and
  `budgetRefusal` refuses with "workspaceToken or VANTAGE_WORKSPACE_TOKEN must be set". That
  wording is what the contract test's credential check matches.
- `update` and `delete`: `budget:<budgetToken>`.

`hitlRequired` is `["write", "delete"]`, as for `aws` and `gcp`, and it is set in Task 3, with the
writes. Setting it earlier fails `audit:connector-consent`, which refuses a manifest that declares
a write without a registered one.

Recoverability: create `true`, because a delete undoes it. Update `false`, because whether
`periods` replaces or merges is UNVERIFIED. Delete `false`.

---

### Task 1: The budget shape and the budget reads

**Files:** Create `connectors/vantage/src/budget.ts`; modify `src/tools.ts`, `src/server.ts`; test
`connectors/vantage/test/budget.test.ts` and `connectors/vantage/test/budget-list.test.ts`. Adapt
`read-only.test.ts` now: `replyByPath` answers `/v2/budgets` with budget fixtures, and the source
check narrows to `createWriteToolRegistrar` (the `ConsentServer` type import is allowed) until Task
3 drops it. Each task runs `bun run sync:tool-names` for the tools it adds.

**Interfaces:**
- Produces `VantageBudget = Budget & { token: string; costReportToken: string | null;
  workspaceToken: string | null; periods: readonly { startDate: string; endDate: string | null;
  amount: number | null }[]; cadence: { startsAt: string | null; intervalCount: number | null;
  intervalUnit: string | null } | null }`. The kit fields map as follows:
  - `type` is `cost` or `usage` verbatim, and `unit` is `unit`.
  - `currency` is `null`: Vantage budgets carry no currency.
  - `period` is `"<intervalCount> <intervalUnit>"` only when both are non-null, else `null`.
  - The `periods` read: a period whose `start_at` is not a valid day (`utcDay`) is dropped. An
    `end_at` that is absent or invalid is `null`, meaning no end.
  - `limit`, `startDate` and `endDate` come from the **current period**: one with
    `startDate ≤ today` and (`endDate` null or `endDate ≥ today`), today being the UTC day of
    `deps.now()`. If several match, the latest `startDate` wins. Without one, the period with the
    latest `startDate`. With no periods, `null`. `limit` is the period's amount (`strictNumber`).
  - `actualSpend`: among the `performance` entries whose `date` (through `utcDay`) falls inside
    that period, the `actual` of the latest one. Entries may come unsorted. Otherwise `null`.
  - `forecastedSpend` is `null`.
- Produces `vantageBudget(raw: unknown, todayIso: string): VantageBudget | null`. It returns `null`
  only when `token` or `name` is not a non-empty string.
- `registerVantageTools(server)` and `registerVantageToolsWith(server, deps)` now take the consent
  server, like `registerUnleashTools`. `VantageDeps` is unchanged.

- [ ] **Tests first** (`budget.test.ts`):
  - a spec-shaped budget maps to every field above;
  - `"1234.50"` reads as 1234.5;
  - Review Focus 2;
  - the current-period rule picks the open-ended current period, the later of two overlapping
    matches, and a past-only budget's latest period; it gives `null` for no periods, and drops a
    period with no `start_at` (Review Focus 5);
  - `actualSpend` comes from unsorted `performance`;
  - a budget with no token is `null`.
  `budget-list.test.ts`: the list sends `limit=1000` by default, `page` from the cursor, and
  `workspace_token` from `VANTAGE_WORKSPACE_TOKEN`; it gives `nextCursor` only when `links.next` is
  a non-empty string, and counts a budget with no token in `skipped`. The get sends
  `include_performance=true` with the token encoded. A 404 (by `vantageStatus`) reads "no Vantage
  budget <token>", and a `{}` reply throws "Vantage returned no readable budget <token>".
- [ ] Watch them fail.
- [ ] Implement:
  - Move `server.ts` to `createConnectorServer({ name: "nimbus-vantage", version: "0.1.0" })`.
    No write registrar yet, and the manifest is unchanged.
  - Register the two reads with the existing `vantageGet`, and add `vantageStatus`.
  - Before changing anything, snapshot the four original tools from `origin/main`: each as
    `{name, description, inputSchema: z.toJSONSchema(schema, {unrepresentable: "any", io: "input"})}`,
    saved as a JSON fixture. A new test asserts they are unchanged. That is what the gateway's V97
    check hashes.
- [ ] Pass, typecheck. Commit `feat(vantage): read budgets in the cost kit's shape`.

### Task 2: Anomaly alert reads

**Files:** Create `connectors/vantage/src/anomaly-alert.ts`; modify `src/tools.ts`; test
`connectors/vantage/test/anomaly-alert.test.ts`.

**Interfaces:**
- Produces `VantageAnomalyAlert = { token: string; createdAt: string | null; alertedAt: string |
  null; category: string | null; provider: string | null; service: string | null; amount: number |
  null; previousAmount: number | null; sevenDayAverage: number | null; status: string | null;
  feedback: string | null; resources: readonly string[]; costReportToken: string | null }`. The
  amounts go through `strictNumber`. `status` is verbatim, since the values are UNVERIFIED.
- Produces `vantageAnomalyAlert(raw: unknown): VantageAnomalyAlert | null`. It returns `null` only
  when there is no token.
- Tools:
  - `vantage_anomaly_alert_list` takes `cursor`, `limit` (≤ 1000), and `sinceMs?`/`untilMs?`
    (epoch ms). `start_date` is sent only when `sinceMs` is given, and `end_date` only when
    `untilMs` is, each as an ISO 8601 UTC timestamp. When both are given, `sinceMs ≤ untilMs` is
    checked. It also takes `provider?`, `service?` and `costReportToken?`: the first two are free
    text of at most 100 characters, the third a `TOKEN`. `resource_tokens` and the `cost_category`
    filter are left out on purpose.
  - `vantage_anomaly_alert_get` takes `alertToken`.
  - The descriptions say that status values are Vantage's own and that this connector has no
    status write yet.

- [ ] **Tests first:**
  - a spec-shaped alert maps to every field;
  - string amounts follow Review Focus 2;
  - the query carries each filter, URL-encoded, and omits the ones not given, dates included;
  - `sinceMs > untilMs` is refused;
  - paging and `skipped` behave as in Task 1;
  - the get's 404 reads "no Vantage anomaly alert <token>", and a `{}` reply throws.
- [ ] Watch them fail, implement, pass, typecheck.
- [ ] Commit `feat(vantage): read cost anomaly alerts`.

### Task 3: Budget writes

**Files:** Modify `budget.ts`, `src/tools.ts` and `nimbus.extension.json` (`hitlRequired:
["write", "delete"]`). Modify `test/read-only.test.ts`: it is renamed to `reads.test.ts`, it
asserts the READ tools send only GETs, it drops the `describe("the source")` block (which asserts
that `tools.ts` imports no consent kit), and it updates the manifest assertion. Add
`setConnectorMode("gateway")` in `beforeEach` and `resetConnectorModeForTests()` to every Vantage
test file that captures tools, as `unleash/test/tools.test.ts` does. Test
`connectors/vantage/test/budget-writes.test.ts`.

**Interfaces:**
- Produces `budgetRefusal(args, kind: "create" | "update"): string | undefined`. It is called by
  `refuseBefore` AND by the handler. It refuses:
  - `periods` that are empty when given;
  - a period whose end is before its start;
  - two periods that overlap. They are checked on a copy sorted by `startDate`, with inclusive
    ends: a pair overlaps when the earlier has no end, or its end is on or after the next start;
  - more than 60 periods;
  - on create, `unit` given without `type: "usage"`;
  - on create, no workspace (argument or `VANTAGE_WORKSPACE_TOKEN`);
  - on update, nothing to change besides `budgetToken`.
- Produces `budgetBody(args, workspaceToken?): Record<string, unknown>`, using Vantage's snake_case
  names (`start_at`, `end_at`, `amount` as a number, `period_cadence{starts_at, interval_count,
  interval_unit}`, `cost_report_token`). Absent arguments are absent from the body. On create,
  the workspace is resolved once, `args.workspaceToken ?? VANTAGE_WORKSPACE_TOKEN`, and that value
  is ALWAYS sent as `workspace_token`: it is the workspace the scope check approved.
- Shared schema pieces:
  - `day`: matches `^\d{4}-\d{2}-\d{2}$` and round-trips, `utcDay(s) === s`. A bare
    `utcDay(s) !== null` accepts `2026-02-30`, which rolls over to March;
  - `amount`: > 0 and ≤ 1e12;
  - `name`: 1–255 characters, trimmed, not blank;
  - `workspaceToken` and `costReportToken`: `TOKEN`;
  - `unit`: 1–64 characters, trimmed, not blank;
  - `periods`: 1–60 entries at the schema, on create and on update.
- Tools:
  - `vantage_budget_create` takes `name`, `workspaceToken?`, `costReportToken?`, `type?`
    (`cost` | `usage`, default `cost`), `unit?`, `periods` (1–60 of `{startDate, endDate?,
    amount}`), and `cadence?` (`{startsAt: day, intervalCount 1–366, intervalUnit: "day" | "week"
    | "month" | "year"}`).
  - `vantage_budget_update` takes `budgetToken` and any of `name`, `costReportToken`, `periods`.
    `unit` is left out: Vantage deletes a budget's periods when its type or unit changes. The
    description says the cadence cannot change after creation, and that whether `periods` replaces
    the list or merges into it is UNVERIFIED, so send the complete list.
  - `vantage_budget_delete` takes `budgetToken`.
  - `vantage_budget_update` and `vantage_budget_delete` map a 404 (by `vantageStatus`) to "no
    Vantage budget <token>" in the handler, since gateway mode runs no pre-state read.
  - `capturePreState` is the budget GET, for update and delete.
  - The 403 and 429 wording is from Global Constraints.

- [ ] **Tests first:**
  - Each write's method, path and exact JSON body; a create with only `VANTAGE_WORKSPACE_TOKEN`
    sends it as `workspace_token`.
  - A create and an update answered `{}` return `{ok: true, budget: null}` and do not throw.
  - A 500 whose body contains "403" is not read as the Write-scope error.
  - Review Focus 1, 3 and 4.
  - A create with neither `workspaceToken` nor `VANTAGE_WORKSPACE_TOKEN` is refused, naming both.
  - A delete's 204 with an empty body returns `{ok: true, budgetToken}`.
  - A gateway-mode test calls each handler with each refused input and records no request.
  - A standalone scope test: `workspace:` for create, `budget:` for update and delete, and an
    out-of-scope token refused.
- [ ] Watch them fail, implement, pass, typecheck.
- [ ] Commit `feat(vantage): create, update and delete budgets behind consent`.

### Task 4: Names, the repo gates, docs and sandbox

- [ ] `bun run sync:tool-names` (the three writes and four reads join `VANTAGE_TOOL_NAMES`).
- [ ] `scripts/connector-write-scope.test.ts`: a `vantage` entry in `WRITES` with the three cases,
  using args that pass `refuseBefore`. The create case carries `workspaceToken`.
- [ ] `scripts/connector-tool-contract.test.ts`: run it first. Add a `vantage` entry to
  `ARG_OVERRIDES` for `workspaceToken` (the fixture omits optional keys, and without one the
  create would make no request and pass the HTTP assertions vacuously) and for `periods`, which
  has date fields. No new assertion goes in the contract test; while running it, confirm the
  create reached the stubbed fetch (`budget-writes.test.ts` pins the request itself).
- [ ] `scripts/connector-boot.test.ts`: it reads `hitlRequired` itself, so no edit is expected.
  Confirm it passes.
- [ ] `bun run audit:connector-consent`, then check by hand that each of the three writes is
  registered through `registerWriteTool` and each read through `reg`.
- [ ] Docs:
  - `connectors/vantage/README.md`: the token scopes (Read for reads, Write for writes), the
    seven tools, the scope terms, the account-wide limit of 10,000 requests an hour (the README
    says 1,000 today), and the UNVERIFIED list: `periods` update semantics, alert status values,
    the delete reply body, and the alert date format.
  - `nimbus.extension.json` description: no longer "read-only" or "GET only".
  - `docs/configuration.md`: `vantage` accepts `budget:<budgetToken>` and
    `workspace:<workspaceToken>`.
  - `ROADMAP.md`: step 4.
  - The spec's step 4 row: the two owner rulings, dated.
- [ ] `connectors/vantage/test/sandbox.test.ts`: add a `liveSandboxGate` block on
  `VANTAGE_API_TOKEN` (there is none yet) for the four new reads. Live writes are gated the way `unleash` and `split` gate theirs: by a
  variable naming where the throwaway resource goes, `VANTAGE_SANDBOX_WORKSPACE`, through the same
  `live` helper. They create a budget in that workspace with the scope
  `workspace:<VANTAGE_SANDBOX_WORKSPACE>`, then update its name and delete it in `finally` with
  `budget:<createdToken>` added. A live `*_get` runs only when its `*_list` returned a token.
- [ ] `bun run check` (or its parts, and say so). Commits: `test(vantage): …` and
  `docs(vantage): …`.
