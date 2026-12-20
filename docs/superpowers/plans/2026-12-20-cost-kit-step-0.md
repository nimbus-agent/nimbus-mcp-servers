# Cost kit (step 0) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One cost-row shape and one recommendation shape, in `shared/cost-kit.ts`, returned by `vantage`, `kubecost` and `opencost`; and, on a local gateway branch, the gateway's three mappers reading those shapes with every series key, recommendation id and index item unchanged.

**Architecture:** The kit holds the shapes, the defensive readers and the window helper. Each vendor keeps its own mapping into the kit's shapes (`shared/k8s-allocation.ts` for the two Kubernetes services, `connectors/vantage/src/cost-row.ts` and `recommendation.ts` for Vantage, which absorbs the gateway's tag reader). The gateway's mappers shrink to reading the shapes; equality with today's output is proven by fixtures captured from today's mappers before they change.

**Tech Stack:** Bun 1.4.5, TypeScript strict, zod, Biome; `bun:test`.

**Spec:** `docs/superpowers/specs/2026-12-20-cost-connectors-design.md` (§ Step 0).

## Global Constraints

- No `any`; external data is `unknown` and read defensively. TypeScript strict.
- Tool names do not change: `vantage_cost_list`, `vantage_recommendation_list`, `vantage_cost_get`, `vantage_search`, `kubecost_allocation_list`, `opencost_allocation_list`. All stay read-only (GET only).
- Import depth from a connector source file: `../../../shared/…`.
- No new runtime dependency.
- A malformed amount drops the row and is counted in `skipped`; it is never coerced to 0. A missing currency is `null`.
- Vantage group values are passed whole: the connector never truncates or escapes them (the gateway's `boundedValue` and `escapeValue` do that, and a cut in the connector would move a series).
- Line endings LF. No backslashes through a Bash heredoc: write files with the Write/Edit tools.
- The gateway work is on a local branch in `../Nimbus`; no push, no pin bump in this plan (the pin bump follows the connectors release, through the `connector-tool` skill's phase 2).
- `bun run check` green before each commit in this repo; in the gateway, `bun run preflight:fast` and the touched suites.

## Review Focus

1. A Vantage group value over 200 characters: must reach the gateway whole, so its cut-plus-hash series value is unchanged — Task 3 test `passes a 300-char value whole` and Task 6 identity fixture `long-value`.
2. A tag whose literal value is `__untagged__`: connector emits it as is; the gateway writes `%5F_untagged__` — Task 6 fixture `literal-untagged`.
3. A tag key holding colons (`aws:cloudformation:stack-name`) beside a key `aws`, with the `tags` array out of order: longest-key match — Task 3 test `matches the longest requested key when tags are out of order`.
4. A saved report (`VANTAGE_COST_REPORT_TOKEN` set, no `VANTAGE_GROUP_BY`) whose rows carry a raw `tag` string: a group named literally `tag`, ordered by code unit — Task 3 test `keeps a saved report's raw tag as a group named tag`.
5. Amount spellings: `"1e3"` reads 1000; `"0x10"`, `"Infinity"`, `""` and `null` skip the row — Task 1 test `strictNumber`.

---

## File Structure

| File | Responsibility |
| --- | --- |
| `shared/cost-kit.ts` (new) | `CostRow`, `Recommendation`, `CostListPage`; `strictNumber`, `utcDay`, `textOrNull`; `costWindow` |
| `shared/cost-kit.test.ts` (new) | the kit's own tests |
| `shared/k8s-allocation.ts` | Allocation client; now emits `CostRow` through the kit; the window helper moves out |
| `scripts/k8s-allocation.test.ts`, `scripts/k8s-allocation-fixtures.ts` | updated to the new row |
| `connectors/vantage/src/cost-row.ts` (new) | raw Vantage cost row → `CostRow`, including the tag reader ported from the gateway |
| `connectors/vantage/src/recommendation.ts` (new) | raw Vantage recommendation → `Recommendation` |
| `connectors/vantage/src/tools.ts` | wires both; effective grouping; window through the kit |
| `connectors/vantage/src/search-filter.ts` | matches on `Recommendation` fields |
| `connectors/vantage/test/cost-row.test.ts`, `recommendation.test.ts` (new); existing vantage tests | updated |
| READMEs and `nimbus.extension.json` of the three connectors, `docs/architecture.md`, `ROADMAP.md` | docs |
| Gateway: `vantage-cost-mapping.ts`, `k8s-cost-mapping.ts`, `vantage-sync.ts`, their tests, new `cost-shape-identity.test.ts` + fixtures; `vantage-cost-tags.ts` deleted if unused | gateway half |

---

### Task 1: The cost kit

**Files:**
- Create: `shared/cost-kit.ts`, `shared/cost-kit.test.ts`

**Interfaces:**
- Produces:

```ts
export interface CostGroup { readonly name: string; readonly value: string | null }
export interface CostRow {
  readonly date: string;                 // YYYY-MM-DD, UTC
  readonly amount: number;               // finite
  readonly currency: string | null;      // 3 letters as the vendor wrote them, else null
  readonly groups: readonly CostGroup[];
  readonly breakdown?: Readonly<Record<string, number>>;
  readonly usage?: Readonly<Record<string, number>>;
  readonly attributes?: Readonly<Record<string, string>>;
}
export interface SavingEstimate {
  readonly amount: number | null;
  readonly period: "month" | "year";
  readonly currency: string | null;
}
export interface Recommendation {
  readonly id: string;
  readonly provider: string | null;
  readonly accountId: string | null;
  readonly service: string | null;
  readonly resource: string | null;
  readonly description: string | null;
  readonly type: string | null;
  readonly category: string | null;
  readonly saving: SavingEstimate;
  readonly resourcesAffected: number | null;
  readonly createdAt: string | null;     // the vendor's timestamp text, verbatim
  readonly documentationUrl: string | null;
  readonly status: string | null;
}
export interface CostListPage<T> { readonly items: readonly T[]; readonly nextCursor: string | null; readonly skipped: number }
export function strictNumber(value: unknown): number | null;   // finite number or strict numeric string (Vantage)
export function finiteNumber(value: unknown): number | null;   // finite JSON number only (Kubernetes, as today's `finite`)
export function utcDay(value: unknown): string | null;
export function textOrNull(value: unknown): string | null;       // non-empty string, else null
export function currencyOrNull(value: unknown): string | null;   // /^[A-Za-z]{3}$/, else null
export interface CostWindowOptions { readonly maxDays?: number; readonly defaultDays: number | null }
export function costWindow(sinceMs: number | undefined, untilMs: number | undefined, nowMs: number, options: CostWindowOptions): { readonly startMs: number | null; readonly endMs: number };
export const MAX_EPOCH_MS: number; // 253_402_300_799_999
```

- [ ] **Step 1: Write the failing tests** in `shared/cost-kit.test.ts`:

```ts
describe("strictNumber", () => {
  it("reads finite numbers and strict numeric strings", () => {
    expect(strictNumber(12.5)).toBe(12.5);
    expect(strictNumber("100.0")).toBe(100);
    expect(strictNumber(" 1e3 ")).toBe(1000);
    expect(strictNumber("-2.5")).toBe(-2.5);
  });
  it("refuses every other spelling", () => {
    for (const v of ["0x10", "Infinity", "", "1,000", null, undefined, Number.NaN, Number.POSITIVE_INFINITY, {}]) {
      expect(strictNumber(v)).toBeNull();
    }
  });
});
describe("finiteNumber", () => {
  it("reads finite numbers only", () => {
    expect(finiteNumber(7)).toBe(7);
    for (const v of ["12", "NaN", null, Number.NaN, Number.NEGATIVE_INFINITY]) expect(finiteNumber(v)).toBeNull();
  });
});
describe("utcDay", () => {
  it("gives the UTC day of a timestamp or date", () => {
    expect(utcDay("2023-06-05")).toBe("2023-06-05");
    expect(utcDay("2026-11-01T23:30:00-02:00")).toBe("2026-11-02");
  });
  it("refuses what does not parse", () => {
    expect(utcDay("not a date")).toBeNull();
    expect(utcDay(1_700_000_000_000)).toBeNull();
  });
});
describe("currencyOrNull", () => {
  it("keeps three letters as written", () => { expect(currencyOrNull("usd")).toBe("usd"); });
  it("refuses anything else", () => { expect(currencyOrNull("US$")).toBeNull(); expect(currencyOrNull(null)).toBeNull(); });
});
describe("costWindow", () => {
  const NOW = Date.UTC(2026, 11, 20, 15, 0);
  it("rounds the start back to UTC midnight and defaults the end to now", () => {
    expect(costWindow(Date.UTC(2026, 11, 1, 13, 45), undefined, NOW, { defaultDays: 7 }))
      .toEqual({ startMs: Date.UTC(2026, 11, 1), endMs: NOW });
  });
  it("defaults the start to defaultDays before the end", () => {
    expect(costWindow(undefined, NOW, NOW, { defaultDays: 7 }).startMs).toBe(Date.UTC(2026, 11, 13));
  });
  it("leaves the start open when defaultDays is null", () => {
    expect(costWindow(undefined, undefined, NOW, { defaultDays: null })).toEqual({ startMs: null, endMs: NOW });
  });
  it("refuses a reversed pair before rounding", () => {
    expect(() => costWindow(NOW, NOW - 1, NOW, { defaultDays: 7 })).toThrow("untilMs must be after sinceMs");
  });
  it("accepts the gateway's 45-day first sync at any time of day under a 62-day cap", () => {
    const until = Date.UTC(2026, 11, 20, 23, 59, 59);
    expect(() => costWindow(until - 45 * 86_400_000, until, until, { defaultDays: 7, maxDays: 62 })).not.toThrow();
  });
  it("refuses a window over maxDays", () => {
    expect(() => costWindow(NOW - 63 * 86_400_000, NOW, NOW, { defaultDays: 7, maxDays: 62 }))
      .toThrow("the window may not exceed 62 days");
  });
});
```

- [ ] **Step 2: Run** `bun test shared/cost-kit.test.ts` — Expected: FAIL (module not found).
- [ ] **Step 3: Implement `shared/cost-kit.ts`.** `strictNumber` is the gateway's `numberOrNumericString` (charset `/^[-+.\deE]+$/` on the trimmed string, then `Number`, finite only). `costWindow`'s checks and messages are `k8s-allocation.ts`'s `allocationWindow` / `checkSpan`, in milliseconds; with `maxDays` absent there is no cap. Header comment: what the kit is for and the rule that a vendor mapper never coerces a bad amount.
- [ ] **Step 4: Run** `bun test shared/cost-kit.test.ts` — Expected: PASS.
- [ ] **Step 5: Commit** `git add shared/cost-kit.ts shared/cost-kit.test.ts && git commit -m "feat(cost): a shared cost kit: row and recommendation shapes, readers, window"`

---

### Task 2: Kubecost and OpenCost return `CostRow`s

**Files:**
- Modify: `shared/k8s-allocation.ts`, `scripts/k8s-allocation.test.ts`, `scripts/k8s-allocation-fixtures.ts`
- Modify: `connectors/kubecost/README.md`, `connectors/opencost/README.md`, both `nimbus.extension.json`

**Interfaces:**
- Consumes: `CostRow`, `CostListPage`, `costWindow`, `textOrNull`, `finiteNumber` from Task 1. Every Kubernetes number goes through `finiteNumber` (a numeric string is not accepted, as today).
- Produces: `allocationRows(root: unknown, offset: number, limit: number, span: AllocationSpan, aggregate: string): CostListPage<CostRow>`; `ALLOCATION_MAX_DAYS = 62` kept. `AllocationRow` is deleted.

Mapping of one allocation (key `k`, aggregate `a`, the request's `aggregate` or `namespace`):
`{ date, amount: totalCost, currency: null, groups: [{ name: a, value: k }], breakdown: { cpuCost, ramCost, gpuCost, pvCost, networkCost, loadBalancerCost, sharedCost, externalCost } (finite ones only), usage: { minutes } (when finite), attributes: { ...kept properties, start, end, name (only when ≠ k) } }`. A row whose `totalCost` is not finite, or whose day cannot be read, is counted in `skipped`. Ordering and cursor are unchanged (date, then key).

- [ ] **Step 1: Update the tests** in `scripts/k8s-allocation.test.ts`. Replace the row assertions with the new shape; add:

```ts
it("returns a CostRow per allocation per day", async () => {
  // TWO_DAYS fixture, aggregate namespace
  expect(page.items[0]).toEqual({
    date: "2026-11-20", amount: /* fixture totalCost */, currency: null,
    groups: [{ name: "namespace", value: /* fixture key */ }],
    breakdown: { /* the eight finite component costs */ },
    usage: { minutes: /* fixture */ },
    attributes: { /* kept properties */, start: /* … */, end: /* … */ },
  });
});
it("skips a row whose totalCost is not a finite number, never zeroes it", async () => {
  // ODD_REPLY today holds three rows that will now be skipped: `odd` (totalCost "NaN"),
  // `undated`, and `nope` (7, not an object). Add `stringy` (totalCost "12") and a valid
  // row `good` (totalCost 4.5, cpuCost null, ramCost 1.5).
  expect(page.items).toHaveLength(1);
  expect(page.items[0]?.amount).toBe(4.5);
  expect(page.skipped).toBe(4);
});
it("omits a non-finite component from breakdown, never zeroes it", async () => {
  expect(page.items[0]?.breakdown).toEqual({ ramCost: 1.5 });
});
it("names the group after the requested aggregate", async () => {
  // aggregate "label:team"
  expect(page.items[0]?.groups[0]?.name).toBe("label:team");
});
```

Fill the `/* … */` values from the fixtures file; extend `ODD_REPLY` with the two non-finite `totalCost` rows.
- [ ] **Step 2: Run** `bun test scripts/k8s-allocation.test.ts` — Expected: FAIL on the new shape.
- [ ] **Step 3: Implement** in `shared/k8s-allocation.ts`: `rowOf` returns `CostRow | undefined`; `allocationWindow` calls `costWindow(..., { defaultDays: 7, maxDays: ALLOCATION_MAX_DAYS })` and converts to seconds; the tool description lists the new item fields and says a row with an unreadable cost is counted in `skipped`. Update the two READMEs and manifest descriptions to the new item shape.
- [ ] **Step 4: Run** `bun test scripts/k8s-allocation.test.ts scripts/connector-tool-contract.test.ts` — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -am "feat(kubecost,opencost)!: return the cost kit's CostRow"`

---

### Task 3: Vantage cost rows

**Files:**
- Create: `connectors/vantage/src/cost-row.ts`, `connectors/vantage/test/cost-row.test.ts`
- Modify: `connectors/vantage/src/tools.ts`, `connectors/vantage/test/cost-list.test.ts`, `connectors/vantage/test/fixtures.ts`

**Interfaces:**
- Consumes: Task 1.
- Produces:

```ts
export const VANTAGE_DEFAULT_GROUP_BY: readonly string[]; // ["provider", "service", "account_id"]
export function effectiveGroupBy(envGroupBy: string, reportToken: string): readonly string[];
// envGroupBy split on ",", trimmed, empties dropped; if non-empty → it; else reportToken === "" → default; else [].
export function vantageCostRow(raw: unknown, groupBy: readonly string[]): CostRow | null;
```

`vantageCostRow` reproduces the gateway's `mapVantageCostRow` field selection exactly (spec § tag contract):
- `date` = `utcDay(accrued_at)`, `amount` = `strictNumber(amount)`; either null → null. `currency` = `currencyOrNull(currency)`.
- Tag dims: port `vantage-cost-tags.ts`'s `vantageTagDimensions` (positional match when the array lines up, else longest key; `tags` absent → deprecated `tag` for the first requested key only). Values stay raw; untagged is `null`. When any tag key is requested, the raw `tag` and `tags` fields are consumed (not dimensions).
- A field is a dimension when it is a tag dim, or a non-empty string whose name starts with `tag:` or is not a metric (`accrued_at`, `amount`, `currency`, `*_cost`, `*_amount`).
- `groups` order: `groupBy` entries that are present (first occurrence), then the rest by code-unit order. Values whole.
- `breakdown`: non-`tag:` fields named `*_cost` / `*_amount` whose `strictNumber` is not null.

- [ ] **Step 1: Write the failing tests** in `cost-row.test.ts`, one `it` each, with these names and assertions:
  - `reads the documented row`: `{accrued_at:"2023-06-05",amount:"100.0",currency:"USD",provider:"aws",account_id:"mock_56789",service:"AmazonSNS"}` with the default grouping → `{ date:"2023-06-05", amount:100, currency:"USD", groups:[{name:"provider",value:"aws"},{name:"service",value:"AmazonSNS"},{name:"account_id",value:"mock_56789"}] }`.
  - `orders a saved report's fields by code unit`: same row, `groupBy` `[]` → group names `["account_id","provider","service"]`.
  - `keeps a saved report's raw tag as a group named tag`: row plus `tag:"team-a"`, `groupBy` `[]` → names `["account_id","provider","service","tag"]`, value of `tag` `"team-a"`.
  - `reads requested tags from the tags array by position`: `groupBy ["provider","tag:owner","tag:repo"]`, `tags:["owner:acme","repo:web"]` → groups `tag:owner`=`"acme"`, `tag:repo`=`"web"`, no `tag` or `tags` group.
  - `matches the longest requested key when tags are out of order`: `groupBy ["tag:aws","tag:aws:cloudformation:stack-name"]`, `tags:["aws:cloudformation:stack-name:s1","aws:x"]` → `tag:aws`=`"x"`, `tag:aws:cloudformation:stack-name`=`"s1"`.
  - `marks a missing tag null`: `tags:["owner:"]` → `tag:owner` = `null`; `tags` absent and `tag:"acme"` → first key `"acme"`, second `null`.
  - `treats a tag: field ending in _cost as a dimension`: field `"tag:team_cost":"x"` → a group, not in `breakdown`.
  - `puts numeric _cost and _amount siblings in breakdown`: `total_cost:"5.5"` → `breakdown: { total_cost: 5.5 }`.
  - `passes a 300-char value whole`: a 300-char `service` value is unchanged in `groups`.
  - `drops a row with no usable day or amount`: `amount:"0x10"` → null; `accrued_at:"nope"` → null.
  - `effectiveGroupBy`: `(" a, ,b ", "")` → `["a","b"]`; `("", "")` → default; `("", "rprt_1")` → `[]`.
- [ ] **Step 2: Run** `bun test connectors/vantage/test/cost-row.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement `cost-row.ts`.** Header comment cites `vantage-cost-tags.ts`'s live-verified shape (2026-11-25) and says the reader must stay in step with the gateway's series identity.
- [ ] **Step 4: Wire `vantage_cost_list`** in `tools.ts`: window via `costWindow(p.sinceMs, p.untilMs, deps.now(), { defaultDays: null })` (no cap; `start_date` sent only when `startMs` is not null); rows via `vantageCostRow(raw, effectiveGroupBy(VANTAGE_GROUP_BY, reportToken))`; result `{ items, nextCursor, skipped }`. Update the description: the item shape, `skipped`, and that a missing tag is `null`. Update `cost-list.test.ts`: the request assertions stay; reply assertions move to the new items; add `it("refuses untilMs before sinceMs")`.
- [ ] **Step 5: Run** `bun test connectors/vantage` — Expected: PASS.
- [ ] **Step 6: Commit** `git commit -am "feat(vantage)!: vantage_cost_list returns the cost kit's CostRow"` (add the new files first).

---

### Task 4: Vantage recommendations

**Files:**
- Create: `connectors/vantage/src/recommendation.ts`, `connectors/vantage/test/recommendation.test.ts`
- Modify: `connectors/vantage/src/tools.ts`, `connectors/vantage/test/recommendation-list.test.ts`, `search.test.ts`, `search-filter.test.ts` (`search-filter.ts` already reads `description`, `type`, `service`, `provider`, `category`, the same names `Recommendation` uses; only its doc comment and the test fixtures change)

**Interfaces:**
- Consumes: `Recommendation`, `textOrNull`, `strictNumber`.
- Produces: `export function vantageRecommendation(raw: unknown): Recommendation | null;`

Field map (each via `textOrNull` unless stated): `id`←`token` (null → return null), `provider`, `accountId`←`provider_account_id`, `service`, `resource`: null, `description`, `type`, `category`, `saving`: `{ amount: strictNumber(potential_savings), period: "month", currency: textOrNull(currency_code) }`, `resourcesAffected`←`resources_affected_count` (finite number only, else null), `createdAt`←`created_at`, `documentationUrl`←`documentation_url`, `status`.

- [ ] **Step 1: Write the failing tests:** `maps the documented recommendation` (every field above from the fixture's recommendation); `returns null without a token`; `keeps type and category apart`; `keeps the currency when the saving is missing` (`potential_savings` absent, `currency_code:"USD"` → `saving: { amount: null, period: "month", currency: "USD" }`); `refuses a non-finite resources count` (`"3"` → null). In `search-filter.test.ts`: the filter matches a query against `description`, `type`, `service`, `provider`, `category` of a `Recommendation`.
- [ ] **Step 2: Run** `bun test connectors/vantage` — Expected: FAIL.
- [ ] **Step 3: Implement** `recommendation.ts`; wire `vantage_recommendation_list` (`{ items, nextCursor, skipped }`) and `vantage_search` (maps rows first, then filters; still `{ matches }`). Descriptions name the item shape and that `saving.period` is `month` for Vantage.
- [ ] **Step 4: Run** `bun test connectors/vantage` — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -am "feat(vantage)!: recommendations return the cost kit's Recommendation"` (add new files first).

---

### Task 5: Docs, gates, and the breaking-change commit

**Files:**
- Modify: `connectors/vantage/README.md`, `connectors/vantage/nimbus.extension.json`, `docs/architecture.md` (kit table: a `cost-kit.ts` row), `ROADMAP.md` (*Cost connectors* row rewritten to the spec's steps 0–10, step 0 marked built, link to the spec)

- [ ] **Step 1:** Update the Vantage README tool sections and manifest description: item shapes, `skipped`, `null` tags, `saving.period`.
- [ ] **Step 2: Run** `bun run sync:tool-names` (expected: no change) and `bun run check` — Expected: every gate green, test count up, connector count still 101.
- [ ] **Step 3:** Grep for the removed `AllocationRow` and for `raw Vantage` wording in `docs/` and READMEs: `rg -n "AllocationRow|returns the raw Vantage|rows untouched" --glob '!**/worktrees/**'` — Expected: only `vantage_cost_get`'s line.
- [ ] **Step 4: Commit** with a release-please breaking footer:

```
docs(cost): the cost kit in the READMEs, architecture and roadmap

BREAKING CHANGE: vantage_cost_list, vantage_recommendation_list, vantage_search,
kubecost_allocation_list and opencost_allocation_list return the shared cost kit's
CostRow / Recommendation shapes instead of the vendor's raw rows (Vantage) or the
allocation row (Kubecost, OpenCost). A row with an unreadable amount is now counted in
`skipped` instead of returned as 0.
```

---

### Task 6: Gateway half (local branch in `../Nimbus`)

**Files (all under `../Nimbus/packages/gateway/src/connectors/`):**
- Create: `cost-shape-identity.test.ts`, `cost-shape-identity.fixtures.ts`
- Modify: `vantage-cost-mapping.ts`, `k8s-cost-mapping.ts`, `vantage-sync.ts`, and the tests that feed raw rows to them (`vantage-cost-mapping.test.ts`, `vantage-sync.test.ts`, `k8s-cost-mapping.test.ts`, `k8s-cost-sync.test.ts`, plus any other test a repo-wide search finds stubbing `vantage_cost_list`, `vantage_recommendation_list` or `*_allocation_list`)
- Delete: `vantage-cost-tags.ts` and its test, if nothing else imports them — after moving `VANTAGE_UNTAGGED` into `vantage-cost-mapping.ts` (`boundedValue` stays exported there; `k8s-cost-mapping.ts` imports it)

**Interfaces:**
- Consumes: the shapes from Task 1 (redeclared in the gateway as a local type, since the pinned package is older; the pin bump later swaps to the package's export if it exports one).
- Produces: `mapVantageCostRow(raw: unknown, ctx: { scopeId: string }): CostPoint | null`, `mapVantageRecommendationToItem(raw: unknown, ctx)` reading a `Recommendation`, `mapK8sCostRow(raw: unknown, ctx)` reading a `CostRow`.

- [ ] **Step 1: Branch** `git -C ../Nimbus switch -c dev/asaf/cost-kit-shapes origin/main` (the gateway's `dev/<you>/<topic>` convention).
- [ ] **Step 2: Capture today's output.** Write `cost-shape-identity.fixtures.ts` with raw inputs, named cases: `default-grouping`, `saved-report`, `saved-report-raw-tag`, `tags-positional`, `tags-longest-key`, `tags-deprecated-single`, `missing-tag`, `literal-untagged`, `long-value` (300 chars), `escape` (`a/b%c`), `mixed-currency`, `metric-siblings`, `tag-ending-cost`, `no-dimensions` (a saved report whose row has only `accrued_at`, `amount`, `currency`); recommendations `full`, `no-token`, `no-savings-with-currency`; k8s `namespace`, `controller` (`default/deployment:web`), `long-key` (300 chars). Today's gateway maps only the `namespace` and `controller` aggregates, so there is no `label` case here (the connector side covers it in Task 2). Run each through TODAY's `mapVantageCostRow` / `mapVantageRecommendationToItem` / `mapK8sCostRow` with a scratch script and paste the results into the fixtures file as `EXPECTED_*` constants. Commit: `test(finops): capture today's cost mapper output as identity fixtures`.
- [ ] **Step 3: Produce the new-shape inputs.** A scratch script (in the session scratchpad, not committed) imports `vantageCostRow`, `effectiveGroupBy`, `vantageRecommendation` from this repo and `allocationRows` from `shared/k8s-allocation.ts`, runs the same raw inputs, and prints JSON; paste as `NEW_SHAPE_*` constants.
- [ ] **Step 4: Write the identity test:** for every case, `expect(newMapper(NEW_SHAPE_x, ctx)).toEqual(EXPECTED_x)`, including `seriesKey`, `seriesHash`, `externalId` and `modifiedAt`; for `no-token`, assert `NEW_SHAPE_no_token === null` (the connector drops it; the mapper's own test keeps a missing/empty `id` case); plus `vantage-sync` pruning: a sync fed `NEW_SHAPE` recommendations deletes exactly the stored ids that today's sync deletes. Run `bun test src/connectors/cost-shape-identity.test.ts` — Expected: FAIL (mappers still read raw).
- [ ] **Step 5: Rewrite the mappers.** Each re-checks the row, since it crossed a process boundary: `date` a calendar-valid `YYYY-MM-DD`, `amount` a finite number, else null.
  Vantage: no groups → `kind: "other"`, `key: null`, `value: "total"` (today's rule). Otherwise first group → kind/key (`tag:` prefix → `tag`, else `KIND_BY_FIELD`, else `other`); value = groups joined by `" / "`, each `tag:`-named group through `tagValue` (a `null` value is untagged), every other group through `escapeValue` — a non-`tag:` group whose value is not a non-empty string makes the row null; the whole through `boundedValue`; `groupings` = group names; `provider` / `cloudService` from the `provider` / `service` groups.
  K8s: `key` = `groups[0].value`, which must be a non-empty string; `boundedValue(key)`, no escaping; `amount` from `row.amount`. Recommendation: fields from `Recommendation`, `estimatedMonthlySavings` = `saving.period === "month" ? saving.amount : null`, `currency` = `saving.currency`, `createdAtMs` = `Date.parse(createdAt)` when finite. `vantage-sync.ts` stops passing `groupBy` to the mapper.
- [ ] **Step 6: Run** the identity test — Expected: PASS. Then update the other touched tests' stubbed tool replies to the new shapes and run `bun test src/connectors/ src/finops/` and `bun run preflight:fast` — Expected: PASS.
- [ ] **Step 7: Commit** `feat(finops): read the connectors' cost kit shapes (needs @nimbus-dev/connectors 0.27)`. Do not bump the pin; leave the branch local and note in the commit body that it merges only with the pin bump, with no gateway release in between.

---

## Self-review notes

- Spec coverage: kit (T1), k8s (T2), Vantage rows + tags (T3), recommendations + search (T4), docs/roadmap/changelog (T5), gateway mappers + identity proof + pruning (T6). Release itself is the owner's act after T5.
- The window cap: Vantage has none today and gets none (`maxDays` absent); k8s keeps 62 ≥ 46.
