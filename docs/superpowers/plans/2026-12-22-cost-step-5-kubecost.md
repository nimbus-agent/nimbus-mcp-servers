# Cost step 5 — Kubecost budgets and alerts — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The `kubecost` connector reads budgets, alert configs and alert status, and creates,
updates and deletes budgets behind the consent gate.

**Architecture:**
- `server.ts` moves from `runReadOnlyMcpConnector` to `createConnectorServer`, as `vantage` did in
  step 4. `registerKubecostTools(server)` builds a read registrar and a write registrar.
- `shared/k8s-allocation.ts` exports the JSON config its allocation getter already builds (base URL
  from `KUBECOST_URL`, optional bearer token), so the new reads and writes reuse it. `opencost` is
  unchanged.
- New modules: `connectors/kubecost/src/budget.ts` (shape, refusals, body) and
  `connectors/kubecost/src/alert.ts` (alert config and status shapes).

**Tech Stack:** Bun, TypeScript strict, zod, Biome. No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-20-cost-connectors-design.md` (step 5 row; Goals;
anti-goal "a guessed number").

**Reviewed:** a fresh opus reviewer, 2026-12-22 (Antigravity could not run headless here: it was
denied a command permission). All eleven findings are folded in: `scrubSecrets` on `lastError`
and `filter`, Teams webhooks and exact secret strings in the leak tests, the pre-state checked
through a standalone approved update, the write-scope entry through `CALL_ENV`, the repo gates
moved into Task 3, `data: null` as empty, an object `data` on create, a monthly create requiring
`intervalDay`, `kind: "soft"`, the per-alert recipient fields named, and the sandbox cleanup by
name.

**Owner rulings (2026-12-22), which narrow the spec's step 5 row:**
1. **Alerts are reads only.** Kubecost documents no alert write API. Alerts are set in the UI or in
   Helm values, and Helm overwrites UI-made alerts on every pod restart. The reads are
   `/model/alerts/configs` and `/model/alerts/status`.
2. **Budget actions are kept but never edited.** No write can set `actions`, and an update sends the
   budget's existing actions back unchanged. Reads show each action's percentage and recipient
   counts, never a webhook URL or an email address.
3. **The current docs are the target:** IBM's Kubecost 2.x Budget API page. `POST /model/budget`
   creates, or updates when the body has an `id`, sending both `type` and `budgetType` (the older
   docs name the field `type`; a Go decoder ignores the unknown one). `GET /model/budgets` lists.
   `DELETE /model/budget?id=<id>` deletes. All of it is UNVERIFIED, and the live sandbox test logs
   what a running instance answers.

## Global Constraints

- No `any`; external data is `unknown`. LF line endings. Files are written with Write/Edit, never a
  Bash heredoc.
- Every write registers through `createWriteToolRegistrar` (`shared/consent-kit.ts`); every read
  through the zod read registrar. The consent audit is per connector, so check each tool by hand.
- **Host:** the owner's own `KUBECOST_URL`, validated by `allocationBaseUrl` (http or https, no
  credentials, no query or fragment; https, or http on loopback, when `KUBECOST_TOKEN` is set). The
  manifest keeps `network: []`.
- **A model-chosen budget id** reaches a query string (delete) and a body (update). It is checked at
  the schema with `BUDGET_ID = /^[A-Za-z0-9_-]{1,128}$/` and URL-encoded anyway.
- **"A guessed number" is an anti-goal.** Amounts go through `strictNumber`; an unreadable one is
  `null`, never 0.
- **Kubecost's wrapper:** replies are `{ code, data }`. A reply whose `code` is a number other than
  200 is an error even on HTTP 200. A read throws `Kubecost <code>: <message snippet>`. A write
  throws `Kubecost refused the budget write (code <code>): <snippet>`, since the body says it was
  not applied.
- **A write never throws after a 2xx** whose body has no failing `code`. An empty or non-JSON 2xx is
  `{}` (the shared sender), and the tool returns `{ ok: true, budget: null }`.
- **Never shown:** webhook URLs (`slackWebhooks`, `msTeamsWebhooks`, `globalSlackWebhookUrl`,
  `globalMsTeamsWebhookUrl`, any per-alert webhook) and email addresses. Not in a tool's output,
  not in a captured pre-state, not in an error, not in an alert's `lastError` or `filter`. Errors
  keep Kubecost's bounded body snippet (the contract test requires upstream text), but every
  kubecost error message, `lastError` and `filter` passes through `scrubSecrets(text)` (in
  `budget.ts`, exported). It replaces URLs FIRST, then emails: each `http(s)://` run up to a
  quote, whitespace, `<`, `>` or the end becomes `<url>` (so a Teams path with `@` and a
  `\u0026sig=` query, as Go escapes `&`, goes whole), then each remaining `x@y.z` becomes
  `<email>`. A Go client error quotes the URL it failed on, and an SMTP error the recipient.
- **Fixtures carry all three recipient kinds:** an email, a Slack webhook
  (`https://hooks.slack.com/services/T000/B000/slacksecret`) and a Teams webhook
  (`https://example.webhook.office.com/webhookb2/aaa@bbb/IncomingWebhook/teamssecret` and, in the
  error test, a `…?api-version=1&sig=sigsecret` one). Leak tests assert that the exact secret
  strings (`slacksecret`, `teamssecret`, `sigsecret`, the email) are absent, not just markers.
- `kubecost_allocation_list` is unchanged byte for byte (name, description, input schema): the
  gateway's V97 check hashes it.

## Review Focus

1. **An update keeps the actions.** The update body carries the read budget's `actions` deep-equal,
   webhook URLs included, while the tool's output, its pre-state and any error contain none of
   them. (Task 3 test: a budget whose action has all three recipient kinds; the POST body has
   them; the answer has no secret string. The pre-state is checked through
   `approvedStandaloneWrite`, since gateway mode never calls `capturePreState`: the executed audit
   entry's `detail.preState` must first `toMatchObject({ id, name })`, then contain no secret.)
2. **HTTP 200 with a failing `code`.** `{code: 500, message: "…"}` on a read is an error naming the
   code; on a create it throws the write-refused message; it is never an empty list or `ok: true`.
   (Tasks 1 and 3.)
3. **A hostile budget id.** `a&id=b`, `../x`, `a b` and a 129-character id are refused at the
   schema, before any request, in gateway and standalone mode. (Task 3.)
4. **`intervalDay` that does not fit `interval`.** Weekly takes 0–6, monthly 1–31; a mismatch is
   refused before any request; an update that changes `interval` without `intervalDay` is refused,
   since the old day may not fit. (Task 3.)
5. **A `KUBECOST_URL` with a path prefix** (`https://host/kubecost`) is kept in every new read and
   write URL, and the create's scope target is `instance:<host[:port]>`, lowercased, without the
   path. (Tasks 1 and 3.)

## Docs check (2026-12-22)

- Budget API (IBM, Kubecost Self Hosted 2.x): body fields `name` (required), `budgetType`
  (`allocations` | `asset` | `cloud` | `collections`), `values` (map of category to list of names,
  e.g. `{"namespace": ["kubecost"]}`), `interval` (`weekly` | `monthly`), `intervalDay` (weekly:
  0 = Sunday; monthly: day of month), `spendLimit` (int), `id` (update only), `actions`
  (`[{percentage, emails, slackWebhooks, msTeamsWebhooks}]`). The examples also send
  `kind: "soft"`. Reply: `{code: 200, data: [budget...]}`, each with `id`, `name`, `budgetType`,
  `values`, `kind`, `interval`, `intervalDay`, `spendLimit`, `actions` (with `lastFired`),
  `window {start, end}`, `currentSpend`.
- The archived kubecost/docs repo (last content at commit 94fe629ed7, October 2025) names the type
  field `type` and deletes through `DELETE /model/deleteBudget`.
- Alerts (same docs): configured in the UI or Helm; `values.yaml` is the source of truth. Types:
  `budget`, `efficiency`, `recurringUpdate`, `spendChange`, `assetBudget`, `cloudReport`,
  `cloudCostBudget`, `health`, `diagnostic`. Fields: `window`, `aggregation`, `filter`,
  `threshold`, `efficiencyThreshold`, `spendThreshold`, `baselineWindow`, `relativeThreshold`,
  `costMetric`. `/model/alerts/configs` returns the alert config (the ConfigMap's `alerts.json`:
  `globalAlertEmails`, `globalSlackWebhookUrl`, `frontendUrl`, `alerts`). `/model/alerts/status`
  returns the running alerts with `scheduledOn`, `lastRun`, `nextRun`, `lastError`.
- Currency is a display setting (`kubecostProductConfigs.currencyCode`) and is not in the reply, so
  `currency` is `null`.

## Tools

| Tool | Kind | Request |
| --- | --- | --- |
| `kubecost_budget_list` | read | `GET /model/budgets`, paged client-side |
| `kubecost_budget_get` | read | `GET /model/budgets`, the one with `id` |
| `kubecost_alert_list` | read | `GET /model/alerts/configs` |
| `kubecost_alert_status_list` | read | `GET /model/alerts/status` |
| `kubecost_budget_create` | write | `POST /model/budget` |
| `kubecost_budget_update` | write | `GET /model/budgets`, then `POST /model/budget` with `id` |
| `kubecost_budget_delete` | write | `GET /model/budgets`, then `DELETE /model/budget?id=<id>` |

Write scope: env `NIMBUS_MCP_KUBECOST_WRITE_SCOPE`, kinds `budget` and `instance`. A create targets
`instance:<host of KUBECOST_URL>`; an update or delete targets `budget:<id>`.

---

### Task 1: The shared config, the server move and the budget reads

**Files:** Modify `shared/k8s-allocation.ts`, `connectors/kubecost/src/tools.ts`,
`connectors/kubecost/src/server.ts`. Create `connectors/kubecost/src/budget.ts`. Tests:
`connectors/kubecost/test/original-tools.test.ts` (+ `original-tools.json`),
`connectors/kubecost/test/budget.test.ts`, `connectors/kubecost/test/budget-reads.test.ts`.

**Interfaces:**
- Produces, in `shared/k8s-allocation.ts`: `allocationJsonConfig(api: AllocationApi, fetch?:
  JsonFetch): JsonApiConfig`, the base and headers `registerAllocationTools` used inline (which now
  calls it). Also `allocationHost(urlEnv: string): string`: the lowercased `host` (with port) of the
  validated base URL.
- Produces `KubecostBudget = Budget & { id: string; values: Readonly<Record<string, readonly
  string[]>>; intervalDay: number | null; kind: string | null; actions: readonly
  KubecostBudgetAction[] }` and `KubecostBudgetAction = { percentage: number | null; emailCount:
  number; slackWebhookCount: number; msTeamsWebhookCount: number; lastFired: string | null }`.
  Kit fields:
  - `type` is `budgetType`, else `type`, verbatim; `period` is `interval` verbatim;
  - `limit` is `strictNumber(spendLimit)`; `actualSpend` is `strictNumber(currentSpend)`;
  - `unit`, `currency` and `forecastedSpend` are `null`;
  - `startDate` and `endDate` are `utcDay` of `window.start` and `window.end`.
  - `values` keeps string entries of array values only; a key with none left is dropped.
  - Counts are the lengths of the arrays, counting only string entries.
- Produces `kubecostBudget(raw: unknown): KubecostBudget | null` (null when `id` or `name` is not a
  non-empty string) and `budgetData(root: unknown, label: string): readonly unknown[]`, which
  throws on a failing `code` (Global Constraints) and on a `data` that is neither an array nor
  `null`. With a passing `code`, `data: null` is an empty list: Go encodes a nil slice as `null`,
  which is what an instance with no budgets may answer.
- `registerKubecostTools(server: KubecostServer)` and `registerKubecostToolsWith(server, deps:
  { fetch?: JsonFetch; now?: () => number })`, with `KubecostServer = ConsentServer & { tool:
  (...args: never) => unknown }` as in vantage.

- [ ] **Snapshot first:** from `origin/main`, write `original-tools.json` for
  `kubecost_allocation_list` as `{name, description, inputSchema: z.toJSONSchema(schema,
  {unrepresentable: "any", io: "input"})}`, and a test that the registered tool still matches it.
- [ ] **Tests first:**
  - `budget.test.ts`: a doc-shaped budget maps to every field above; `spendLimit: "400"` reads
    as 400 and `"n/a"` as null; an action with two emails and one Slack webhook reads
    `{emailCount: 2, slackWebhookCount: 1, msTeamsWebhookCount: 0}` and the mapped JSON contains no
    `@` and no `hooks.`; a budget with no `id` is null; `type` falls back to the old field.
  - `budget-reads.test.ts`: the list sends one `GET <base>/model/budgets` (a base with a path
    prefix keeps it, Review Focus 5), pages with `limit` (1–1000, default 200) and a cursor that is
    a decimal offset, gives `nextCursor` only when more remain, counts an unreadable budget in
    `skipped`; `{code: 500, message: "boom"}` on HTTP 200 throws "Kubecost 500" (Review Focus 2);
    a reply without a `data` array throws; an HTTP 404 on the list reads "this Kubecost has no
    budget API (404 on /model/budgets)". The get returns the budget with that `id`, and "no
    Kubecost budget <id>" when none has it.
  - With a token set, the `Authorization: Bearer` header is sent, as the allocation tool sends it.
- [ ] Watch them fail.
- [ ] Implement. `server.ts` becomes `createConnectorServer({ name: "nimbus-kubecost", version:
  "0.1.0" })`, `registerKubecostTools(server)`, `await start()`. No write yet.
- [ ] `scripts/k8s-allocation.test.ts` passes `names: KUBECOST_TOOL_NAMES` and asserts that
  `registerAllocationTools` registers exactly those: pin its kubecost case to
  `["kubecost_allocation_list"]`, since the list grows.
- [ ] Pass; `bun test connectors/kubecost scripts/k8s-allocation.test.ts`; typecheck;
  `bun run sync:tool-names`. Commit `feat(kubecost): read budgets in the cost kit's shape`.

### Task 2: Alert reads

**Files:** Create `connectors/kubecost/src/alert.ts`; modify `src/tools.ts`. Test
`connectors/kubecost/test/alert.test.ts`.

**Interfaces:**
- Produces `KubecostAlert = { id: string | null; type: string; window: string | null; aggregation:
  string | null; filter: string | null; threshold: number | null; efficiencyThreshold: number |
  null; spendThreshold: number | null; baselineWindow: string | null; relativeThreshold: number |
  null; costMetric: string | null; emailCount: number; slackWebhookSet: boolean;
  msTeamsWebhookSet: boolean }`. An alert with no string `type` is skipped. Text fields are cut at
  253 characters; `filter` is scrubbed. The per-alert recipient fields are Kubecost's
  `ownerContact` (emails; `emailCount` counts its string entries), `slackWebhookUrl` and
  `msTeamsWebhookUrl` (each `…Set` is "a non-empty string"); none of the three is ever copied
  into the output. The global ones are `globalAlertEmails`, `globalSlackWebhookUrl` and
  `globalMsTeamsWebhookUrl`.
- Produces `KubecostAlertStatus = { type: string | null; window: string | null; aggregation:
  string | null; filter: string | null; scheduledOn: string | null; lastRun: string | null;
  nextRun: string | null; lastError: string | null }`, the alert fields read from the entry's
  `alert` object when it has one, else from the entry itself (UNVERIFIED nesting). `lastError` is
  scrubbed, then cut at 500 characters.
- Tools:
  - `kubecost_alert_list` (no input) returns `{ alerts, globalEmailCount, globalSlackWebhookSet,
    globalMsTeamsWebhookSet, skipped }`. The config is `root.data` when `root` has a `data`
    object, else `root`; a failing `code` throws.
  - `kubecost_alert_status_list` (no input) returns `{ items, skipped }` from a `data` array, or a
    top-level array.
  - Both descriptions say alerts are set in the Kubecost UI or Helm (where Helm wins), that this
    connector does not write them, and that recipients appear as counts.

- [ ] **Tests first:** a doc-shaped config (the docs' `alerts.json`, with a Slack webhook and two
  global emails) maps to every field, and `JSON.stringify` of the answer has no `@` and no
  `hooks.`; both wrapper forms parse; a failing `code` throws; a status entry with an `alert`
  object and one without both map; a long `lastError` is cut; a `lastError` of
  `Post "https://hooks.slack.com/services/T000/B000/slacksecret": dial tcp: timeout` and one
  naming `ops@example.com` come back with `<url>` and `<email>` and without the secrets.
- [ ] Watch them fail, implement, pass, typecheck, `sync:tool-names`.
- [ ] Commit `feat(kubecost): read alert configs and their schedule status`.

### Task 3: Budget writes

**Files:** Modify `budget.ts`, `src/tools.ts`, `nimbus.extension.json` (`hitlRequired: ["write",
"delete"]`). Test `connectors/kubecost/test/budget-writes.test.ts`. Every kubecost test file that
captures tools sets `setConnectorMode("gateway")` in a file-level `beforeEach` and resets it in
`afterEach` (a shared helper would trip the consent audit's one-caller rule).

**Interfaces:**
- Schema pieces: `BUDGET_ID`; `name` trimmed 1–255; `budgetType` enum; `values` a record of 1–20
  keys matching `/^[A-Za-z][A-Za-z0-9_.:/-]{0,252}$/`, each 1–50 names of 1–253 characters with
  no control character; `interval` enum `weekly` | `monthly`; `intervalDay` int 0–31;
  `spendLimit` a positive integer ≤ 1e12 (the docs type it `int`).
- Produces `budgetRefusal(args, kind: "create" | "update"): string | undefined`, called by
  `refuseBefore` and by the handler. It refuses: a weekly `intervalDay` outside 0–6 and a monthly
  one outside 1–31 (on update, judged against the new interval when given, else not judged until
  the read — the handler re-checks against the read budget's interval); on create, a monthly
  budget without `intervalDay` (Go would decode the missing day as 0, which no month has; a weekly
  one may omit it, 0 being Sunday); on update, nothing to change besides `budgetId`; on update, a
  new `interval` without `intervalDay`.
- Produces `createBody(args): Record<string, unknown>` = `{ name, type: budgetType, budgetType,
  values, kind: "soft", interval, intervalDay?, spendLimit }` (no `id`, no `actions`; every doc
  example sends `kind: "soft"`, and an update keeps the read `kind`), and
  `updateBody(read: Record<string, unknown>, args): Record<string, unknown>`: the read budget's own
  record with `window` and `currentSpend` removed, the given fields replaced, `type` and
  `budgetType` both set to the read type, and `id` kept. `actions` stays exactly as read.
- Tools:
  - `kubecost_budget_create`: `recoverable: true`, scope `instance:<allocationHost>`. Returns
    `{ ok: true, budget }`, where `budget` is the mapped `data`: `data` itself when it is an
    object, else the only entry, else the last entry whose `name` equals the given name, else
    `null`. `instance:` uses `URL.host`, which drops a default port (`https://h:443` scopes as
    `instance:h`); the README says so.
  - `kubecost_budget_update`: `recoverable: false`, `capturePreState` is the MAPPED budget (so no
    webhook or email is audited), scope `budget:<id>`. The handler reads the list, refuses "no
    Kubecost budget <id>", re-checks `intervalDay` against the effective interval, then POSTs
    `updateBody`. Returns `{ ok: true, budget }` as for create (matched on `id`).
  - `kubecost_budget_delete`: `recoverable: false`, the same pre-state and scope. The handler reads
    the list and refuses a missing id (Kubecost may answer 200 for an unknown id), then sends
    `DELETE /model/budget?id=<encoded id>`. Returns `{ ok: true, budgetId }`.
  - A write reply with a failing `code` throws the write-refused message (Review Focus 2).

- [ ] **Tests first:**
  - Each write's method, URL and exact JSON body, against a stub that answers `GET /model/budgets`
    with a fixture; a create with `KUBECOST_URL=https://Host:9443/kubecost` posts to
    `https://Host:9443/kubecost/model/budget` and is scoped `instance:host:9443` (Review Focus 5).
  - Review Focus 1, 2, 3 and 4, each with its message asserted.
  - An update answered HTTP 400 whose body echoes the request (a Slack webhook URL and an email)
    throws an error that still names the status and contains `<url>` and `<email>`, and neither
    original.
  - A delete or update of an unknown id makes only the GET and reads "no Kubecost budget <id>".
  - A create answered `{}` returns `{ ok: true, budget: null }`.
  - A gateway-mode test calls each handler with each refused input and records no request; a
    standalone test: an out-of-scope `budget:` is refused with
    "out of scope: budget:<id> is not in NIMBUS_MCP_KUBECOST_WRITE_SCOPE", and an approved create
    in scope reaches the stub.
- [ ] Watch them fail, implement, pass, typecheck, `sync:tool-names`.
- [ ] The repo gates the first write trips, in this same task so no commit leaves them red:
  - `scripts/connector-write-scope.test.ts`: a `kubecost` entry in `WRITES` with the three cases.
    That harness blocks every request and asserts none was made, so it needs no budget stub; it
    does need `KUBECOST_URL` (the create's `scopeTargetOf` reads it), added to `CALL_ENV`.
  - `scripts/connector-tool-contract.test.ts`: run it; add `ARG_OVERRIDES.kubecost` only for what
    its fixture cannot build (a `values` record, an `intervalDay` that fits). Confirm during the
    run that each budget tool reached the stubbed fetch; update and delete stopping at "no
    Kubecost budget" after their GET is a request made, and that ruling goes in the ledger.
  - `standalone/src/launcher.test.ts` and `scripts/connector-boot.test.ts`: run them, and update
    the eligibility counts in `docs/standalone-launcher.md` from the failure's numbers.
  - Run the full suite (`env -u JIRA_EMAIL -u JIRA_API_TOKEN bun test`) before the commit.
- [ ] Commit `feat(kubecost): create, update and delete budgets behind consent`.

### Task 4: Docs and sandbox

- [ ] `bun run audit:connector-consent`, then check by hand that each write uses
  `registerWriteTool` and each read `reg`.
- [ ] Docs: `connectors/kubecost/README.md` (the seven tools, the shapes, the write scope, the
  owner rulings, and the UNVERIFIED list: the field name, the delete path, the create reply, the
  status nesting, whether an unknown delete id is an error); the manifest description (no longer
  "read-only" or "GET only"); `docs/configuration.md` (`kubecost` kinds `budget` and `instance`);
  `ROADMAP.md` step 5; the spec's step 5 row with the three rulings, dated.
- [ ] `connectors/kubecost/test/sandbox.test.ts` (keep its `runSandboxContractTests` block, as
  vantage does): a `liveSandboxGate` on `KUBECOST_URL` for the
  four reads (gateway mode), logging the keys of the first budget, of the alert config and of the
  first status entry. Live writes gated also on `KUBECOST_SANDBOX_NAMESPACE`: create a budget on
  `{namespace: [<it>]}` with scope `instance:<host>`, rename it, and delete it inside
  `withCleanup`, logging each write's reply `code` and `data` length. The id to clean up comes from
  the create's `budget`, else from `kubecost_budget_list` by the throwaway name, so a create whose
  reply is unreadable still gets deleted.
- [ ] The gates: biome, typecheck, the four audits, `env -u JIRA_EMAIL -u JIRA_API_TOKEN bun test`.
  Commits `test(kubecost): …` and `docs(kubecost): …`.
