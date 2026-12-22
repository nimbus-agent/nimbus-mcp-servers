# Cost connectors — reads and writes for the major cost platforms

Date: 2026-12-20 · Status: agreed. Reviewed by a builder check and by Antigravity; every finding
was checked against the code before it was taken.

## Intent

`@nimbus-dev/connectors` is a self-contained package: any MCP client, on any platform, can run a
connector with no Nimbus gateway. We cannot know which cost platforms its users run, so the package
should cover the major ones, and cover them fully: an agent should be able to read spend and act on
the cost objects that govern it (budgets, anomaly alerts, recommendations, cost-allocation tags).

Today the package has three cost connectors, all read-only, all assuming the user already pays for a
FinOps tool or runs a Kubernetes cost service: `vantage`, `kubecost` and `opencost`. The three clouds'
connectors (`aws`, `azure`, `gcp`) have no cost tool at all, so the most common question — "why did
our bill go up?" — has no answer for a user without a FinOps platform. The gateway's 2026-11-25 ruling
against direct per-cloud billing connectors was about the gateway's own syncs, not about the
standalone package, and does not apply here.

The work is a sequence of releases. **Step 0 builds a shared cost kit** and moves the three existing
cost connectors onto it, so every later connector returns the same shapes and an agent reads cost
from every vendor the same way. Every later step is one platform: its reads and its writes together,
one release, in order of how many users it reaches.

## Goals

- One cost-row shape every cost read returns, from every vendor (step 0).
- One recommendation shape every recommendation read returns (step 0).
- One budget shape every budget read and write uses (introduced by the first step that writes
  budgets, step 1, and reused after).
- Reads and writes for: AWS, Azure, GCP, Vantage, Kubecost, CloudHealth, Flexera One, CloudZero and
  Datadog Cloud Cost. Reads for OpenCost and the sustainability platforms (Cloud Carbon Footprint,
  Climatiq, Watershed), which offer nothing to write.
- Each step leaves `bun run check` green, its READMEs exact, and the roadmap row current.

## Non-goals

- Infrastructure changes. Resizing, stopping or deleting a resource stays with the infra connectors
  (`aws`, `azure`, `gcp`, `kubernetes`), which already gate their own writes. A cost write here
  changes a cost object only.
- The gateway's sync and indexing of the new tools. The gateway decides, per platform, whether to
  sync it; this design only keeps the gateway's EXISTING syncs working (step 0).
- Vendor SDKs. HTTP through the shared fetch kits, or the vendor CLI through `cli-json-kit.ts`, as the
  connectors already do; every runtime dependency stays on the pure-JavaScript allow-list.
- A cross-vendor "cost" connector that fans out to several platforms. One connector per vendor.

## Anti-goals (would make this a failure even if it works)

- **A gateway series that moves.** The gateway indexes Vantage, Kubecost and OpenCost cost series
  keyed by a hash of their dimensions. If the step 0 migration changes any series key for the same
  vendor data, every user's cost history splits in two at the upgrade. Step 0 must prove it does not.
- **A cost write outside the consent gate.** Every mutating tool registers through
  `createWriteToolRegistrar`, checked by hand per tool (the consent audit is per connector, not per
  tool — see CLAUDE.md).
- **A guessed number.** A malformed amount is dropped and counted, never coerced to a value that
  enters a sum; a missing currency is `null`, never assumed USD.
- **A surprise bill.** AWS Cost Explorer charges per API request (USD 0.01 at the time of writing; the
  step's docs check confirms it). A read that pages through a large window must say so in its
  description and must not page on its own.

## Constraints

- Every non-negotiable in `CLAUDE.md`: structural consent, credentials from `process.env` only, no
  `any`, platform equality, AGPL, `server.ts` a bootstrap only.
- Every caller value that reaches a CLI goes through `cliArg` / `awsCliArg` / `azCliArg`; a document
  (a budget definition, say) reaches a CLI as a file, never as an argument.
- A URL a tool takes back (a next-page link) reaches the network only through `resolveUrlWithBase`.
- Reply shapes are written from the vendor's published documentation and marked UNVERIFIED until a
  live account confirms them, as the existing cost connectors do. Each new connector gets a sandbox
  test (`bun run test:sandbox`).
- A new connector raises the connector count pinned in `scripts/connector-gates.test.ts` on purpose.
- After adding or renaming a tool: `bun run sync:tool-names`.
- The gateway pins a `@nimbus-dev/connectors` version. A connectors release changes nothing for gateway
  users until the gateway bumps its pin; a release whose output the gateway reads must ship its
  gateway half in the same pin-bump PR, and no gateway release may go out between the two.

## Approaches considered

- **A. One platform per step, reads and writes together.** Each release is complete for one vendor.
- **B. All reads first, then all writes.** Breadth sooner, but one large write wave at the end, and
  every vendor's consent work done in a second pass.
- **C. A, preceded by a shared cost kit (step 0).** One extra release before any user sees a new
  platform, in exchange for one answer shape across about a dozen connectors and smaller later steps.

**Chosen: C** (owner, 2026-12-20). The owner also chose to move all three existing connectors onto the
kit in step 0 (over leaving them alone, or adding normalised tools beside the old ones), knowing that
it changes `vantage_cost_list`'s output and that the gateway's Vantage, Kubecost and OpenCost syncs
read these tools and must be updated in the same move.

## Step 0 — the cost kit

### What exists

- `shared/k8s-allocation.ts`: the Allocation reader `kubecost` and `opencost` share. It normalises rows
  (`date, key, name, start, end, minutes, properties, cpuCost … totalCost`), drops a non-finite
  number to 0, counts unreadable rows in `skipped`, pages with a cursor that carries its window, and
  caps a window at 62 days.
- `connectors/vantage/src/tools.ts`: `vantage_cost_list` and `vantage_recommendation_list` return
  Vantage's raw rows untouched (`{ items, nextCursor }`).
- In the gateway (`../Nimbus/packages/gateway/src/connectors/`): `vantage-sync.ts` and
  `vantage-cost-mapping.ts` (+ `vantage-cost-tags.ts`) map raw Vantage rows to `CostPoint`s;
  `k8s-cost-sync.ts` and `k8s-cost-mapping.ts` map the normalised allocation rows. The series identity
  (`seriesKeyOf`, `seriesHashOf`) is derived from the dimension kind, key and value those mappers
  compute.

### What step 0 builds

1. **`shared/cost-kit.ts`** (name is the builder's call), with tests:
   - **`CostRow`** — one amount for one UTC day for one group:
     - `date`: `YYYY-MM-DD`, UTC.
     - `amount`: a finite number.
     - `currency`: an ISO 4217 code when the vendor states one, else `null`.
     - `groups`: an ordered list of `{ name, value }` — the dimensions the row belongs to, in the
       vendor's grouping order. A `tag:<key>` name is a tag dimension; a `null` value means the row
       does not carry that tag.
     - `breakdown`: optional `Record<string, number>` of the vendor's component costs (Kubernetes
       `cpuCost`, `ramCost` …; Vantage `*_cost` / `*_amount` siblings).
     - `attributes`: optional `Record<string, string>` of context that is not a grouping (the
       Kubernetes `properties`, the allocation window's start and end, its `name` when it differs
       from the group value).
     - `usage`: optional `Record<string, number>` of non-money measures (Kubernetes `minutes`).
     A Vantage field named `tag:…` is always a dimension, even when it ends in `_cost` or `_amount`;
     only a non-`tag:` field with that ending goes to `breakdown` (today's `isMetricField` rule).
   - **`Recommendation`** — one cost-saving recommendation, with at least: `id` (the vendor's own id,
     verbatim), `provider`, `accountId` (Vantage `provider_account_id`), `service`, `resource` when
     stated, `description`, `type` and `category` (two separate nullable fields, never merged),
     `saving` `{ amount, period, currency }` with the vendor's own period (monthly, annual — carried,
     never converted), `resourcesAffected`, `createdAt`, `documentationUrl`, and `status`. Every field
     `mapVantageRecommendationToItem` reads today has a home here, so the gateway's recommendation
     items, including `modifiedAt` (from `created_at`), stay identical. The field list is checked
     against AWS Cost Optimization Hub's documented object too, so step 1 does not change it.
     `vantage_search`'s filter (`connectors/vantage/src/search-filter.ts`) moves to the new field
     names and keeps matching description, type, service, provider and category.
   - The shared **list envelope** `{ items, nextCursor, skipped }` and the **window** arguments
     `sinceMs` / `untilMs` (epoch ms, start rounded back to UTC midnight), with a per-vendor maximum
     window — the parts of `k8s-allocation.ts` that are not Kubernetes-specific, moved here. The
     window helper has an **optional-start mode**: `vantage_cost_list` keeps omitting `start_date`
     when `sinceMs` is absent, so a saved cost report keeps its own date range. A synced connector's
     maximum window must be at least 46 days: the gateway's first sync asks for 45 days
     (`FIRST_WINDOW_DAYS`), and rounding the start back to midnight adds up to one more.
   - The defensive readers (`finite`, a UTC day from a timestamp, a numeric string accepted only by a
     strict character check, a bounded string) that every vendor mapper uses.
2. **`kubecost` and `opencost`** return `CostRow`s through the kit. Their tool names do not change.
3. **`vantage`**: `vantage_cost_list` returns `CostRow`s; `vantage_recommendation_list` and
   `vantage_search` return `Recommendation`s. Tool names do not change. The tag handling that the
   gateway does today in `vantage-cost-tags.ts` (reading `tag:<key>` values from the row's `tags`
   array, by position or by the longest matching key, a missing tag as untagged) moves into the
   connector, which knows `VANTAGE_GROUP_BY`. `vantage_cost_get` keeps returning the raw report
   definition (it is a definition, not a cost row).
4. **Docs:** each connector's README and `nimbus.extension.json` description state the new shapes;
   `docs/architecture.md` lists the kit; `ROADMAP.md`'s *Cost connectors* row is rewritten to this
   plan's steps; the release's changelog entry says plainly that the three connectors' output changed
   and how.
5. **Gateway half** (`../Nimbus`, a local branch, through the `connector-tool` skill's phase 2): the
   three mappers read `CostRow` / `Recommendation` instead of the raw shapes, the pin moves to the new
   version, and `vantage-cost-tags.ts` is deleted if nothing else uses it.

### How step 0 proves the anti-goal

A **series-identity test** in the gateway: for each of the three vendors, a set of raw reply fixtures
(including the tag cases `vantage-cost-tags.ts` documents, the saved-report case, mixed currencies, a
long value cut by `boundedValue`) is mapped twice — by today's mapper from the raw rows, and by the
new mapper from the rows the new connector produces from the same replies — and every `CostPoint`
must be equal, `seriesKey` and `seriesHash` included. The old mappers are kept in the test (or the
expected points captured as fixtures before the change) until this passes.

The same test covers **recommendations**: the gateway's `mapVantageRecommendationToItem` items, their
`externalId`s, and the pruning in `vantage-sync.ts` that deletes any stored `cost_recommendation`
whose id is missing from the active set. A changed id would delete and recreate every stored
recommendation at the upgrade, so `Recommendation.id` is the vendor's own id, verbatim. Fixtures are
enough for this proof; no live account is needed (the tag shape it relies on was verified against a
live account on 2026-11-25).

The tag contract, fixed so no series moves:

- With `VANTAGE_GROUP_BY` naming `tag:<key>`, the connector emits a group named `tag:<key>`, its value
  read from the `tags` array exactly as `vantage-cost-tags.ts` reads it today (by position when the
  array lines up, else by the longest matching key; when `tags` is absent, from the deprecated `tag`
  field for the first requested key, as today). A row without the tag gets value `null`. The
  connector never invents a sentinel: the gateway mapper keeps turning `null` into its own
  `__untagged__` (`VANTAGE_UNTAGGED`) and escaping a literal one.
- With a saved report's own tag groupings and no `VANTAGE_GROUP_BY` (FO2's reading), the row's raw
  `tag` field is emitted as a group named literally `tag`, an ordinary dimension, as today.
- `groups` order is the effective grouping list first — `VANTAGE_GROUP_BY` when set; else, with no
  `VANTAGE_COST_REPORT_TOKEN`, the default `provider, service, account_id` (the gateway passes the same
  `DEFAULT_GROUP_BY` to its mapper); else, for a saved report, none — then the remaining dimension
  fields in code-unit order: the order `dimensionNames` produces today. Getting this wrong moves
  every default-configuration series (the first group decides the dimension kind).
- Escaping stays where it is today, per vendor: the Vantage mapper escapes `%` and `/` in a dimension
  value, the Kubernetes mapper does not (`dimensionValue: "default/deployment:web"`). The gateway
  mappers are not merged into one helper that would escape both.

A row whose `amount` is not a finite number (or a strict numeric string) is dropped and counted in
`skipped`. This is a small change for Kubecost and OpenCost, whose reader today turns a non-finite
`totalCost` into a 0 row: such a day becomes absent instead of zero, which is what the gateway's
anomaly detector already assumes ("a missing day is not a zero"). A non-finite component in
`breakdown` is omitted, never zeroed.

### Release

A connectors release (a minor bump; the package is 0.x), then the gateway PR that bumps the pin and
carries the mapper change. Nothing else merges into the gateway's release between the two. This is a
clean cut-over: the gateway runs the connectors version it pins (today `^0.25.1`, which on a 0.x
version excludes 0.26 and later; 0.26.0, with `github_issue_search`, is already published, so step 0
cuts 0.27.0 and the gateway's pin bump takes in 0.26.0's change too), so an older gateway never meets the new output, and an older gateway pointed at a
newer standalone connector is not a supported setup. No output-version switch, no dual shape. The
"no gateway release between the two" rule is the owner's release convention, not a mechanical gate.

## Steps 1 onward — one platform per release

Each step: a docs check of the vendor's API before any code, then reads and writes together, a
sandbox test, READMEs, `sync:tool-names`, a hand check of every new tool's registrar, and the
`connector-tool` skill's gateway half for new tools (catalog regeneration, and for writes the
gateway's write rows and the owner's rulings). The tool lists below are the expected scope; the docs
check of each step confirms or trims them.

| Step | Platform | Where | Reads | Writes |
| --- | --- | --- | --- | --- |
| 1 | AWS | existing `aws` connector, `aws` CLI | Cost Explorer cost and usage; budgets; cost anomalies; Cost Optimization Hub recommendations | budget create / update / delete; anomaly monitor and subscription create / update / delete; cost-allocation tag activate / deactivate |
| 2 | Azure | existing `azure` connector (`az` CLI today; the gateway's `azure-cost-query.ts` calls ARM over HTTPS instead — which one is this step's decision) | Cost Management query; budgets; Advisor cost recommendations | budget create / update / delete; Advisor recommendation dismiss / postpone |
| 3 | GCP | existing `gcp` connector, `gcloud` | budgets; Recommender cost recommendations; cost from the Cloud Billing export (it has no cost-query API; how this reaches the export — through this connector or by pointing at the `bigquery` connector — is this step's decision) | budget create / update / delete; recommendation mark claimed / succeeded / failed / dismissed |
| 4 | Vantage | `vantage` | (reads done in step 0) budgets, anomalies | budget create / update / delete. Owner rulings 2026-12-21: the anomaly alert status write waits for a live check of its values (Vantage's spec does not list them); cost report create / update are dropped, since a cost report is a saved view, not a cost object |
| 5 | Kubecost | `kubecost` | budgets and alerts | budget create / update / delete. Owner rulings 2026-12-22: alerts are read only (`/model/alerts/configs`, `/model/alerts/status`; Kubecost documents no alert write API, and Helm overwrites UI-made alerts); budget actions are kept but never written, and reads count recipients without showing them; the writes target IBM's current 2.x Budget API (`POST /model/budget` sending both `type` and `budgetType`, `DELETE /model/budget?id=`), UNVERIFIED until a live sandbox run |
| 6 | CloudHealth | new connector | cost (perspective-grouped), perspectives, budgets, anomalies, recommendations | budget create / update / delete and anomaly feedback; perspectives are read only and rightsizing covers EC2, RDS, EBS, S3 and Azure VMs (owner, 2026-12-22). **Built** (ships in the next release): nine reads, four writes |
| 7 | Flexera One | new connector | cost, dimensions, metrics, billing centers, the anomalies report, recommendations, budgets and their report | budget create / update / delete and recommendation status (owner, 2026-12-22). An earlier ruling that day, reads only, rested on Flexera having no documented budget write API; its `finops-analytics` API file documents one. **Built** (`flexera`, ships in the next release): ten reads, four writes |
| 8 | CloudZero | new connector | cost, budgets | budget writes, per the docs check. Owner ruling 2026-12-22: budget create / update / delete, plus insight status and recommendation status (one recommendation per call, though the API is bulk). **Built** (`cloudzero`, ships in the next release): ten reads, five writes |
| 9 | Datadog Cloud Cost | existing `datadog` connector | cloud cost, anomalies, recommendations, budgets | budget create / update / delete. Docs check 2026-12-22: no public API sets a recommendation's status or dismisses an anomaly. Savings are stated per day, so the kit's saving period gains `day`. **Built** (ships in the next release): eight reads, three writes |
| 10 | Sustainability | new connectors: Cloud Carbon Footprint, Climatiq, Watershed | emissions estimates and reports | none (read-only by nature) |

**The gateway's side of steps 1–10.** The gateway already reads AWS Cost Explorer, Azure Cost
Management, GCP's billing export, CloudHealth, Flexera One, Cloud Carbon Footprint and Climatiq
through its own sync clients (`aws-cost-explorer.ts`, `azure-cost-query.ts`,
`gcp-billing-cost-sync.ts`, `cloudhealth-sync.ts`, `flexera-sync.ts`, `ccf-sync.ts`,
`climatiq-sync.ts`). Watershed has no gateway client, despite the roadmap's Phase 8 row. Those syncs stay as they are; this plan does not move them onto the new
tools. The new tools reach the gateway's agents the way every connector tool does — the
`connector-tool` skill's phase 2 adds them to the catalog. A connector never imports gateway code: the
gateway's clients are read for each vendor's API and auth, and the connector follows the env-only,
no-Vault pattern.

Order within steps 6–10 is the builder's call, by documentation quality and API access. After the
docs check of all four FinOps platforms the owner set it (2026-12-22): CloudZero (step 8), then
Datadog (step 9), then CloudHealth (step 6), then Flexera One (step 7). OpenCost
stays read-only: it has no write API. For CloudHealth, Flexera One, Cloud Carbon Footprint and
Climatiq the gateway's client code (`../Nimbus/packages/gateway/src/connectors/`) is the first place to
read for the vendor's API and auth; Watershed is researched from its own documentation.

Emissions are not money: step 10 returns its own row shape (amount with a unit such as kgCO2e),
designed in that step, and never a `CostRow`.

## Decided by the owner

- Reads and writes for all major platforms, in steps (2026-12-20).
- Approach C: a shared cost kit first (2026-12-20).
- Step 0 moves `vantage`, `kubecost` and `opencost` onto the kit, with the gateway's mapper update in
  the same move (2026-12-20).
- A step ships its writes without waiting for the owner's gateway write rulings (2026-12-20).
  Standalone users get them on release, behind this repo's consent gate; gateway users get them once
  the owner rules on the gateway's write rows, which the `connector-tool` skill's phase 2 raises.

## My calls (correct any)

- "Write" means a cost object only: budgets, anomaly alerts, recommendation status, cost-allocation
  tags. No infrastructure change.
- The cloud cost tools go on the existing `aws`, `azure` and `gcp` connectors, which already hold the
  credentials and the CLI guards, not on new connectors.
- Platform order: the three clouds, then Vantage's and Kubecost's writes, then the FinOps platforms,
  then sustainability.
- The recommendation shape is in step 0 (so the gateway is touched once), but the budget shape waits
  for step 1, the first step that has a budget to read or write.

## Left to the builder

- The kit's file name and module split; the exact `Recommendation` field names, within the rule above.
- Per-vendor window maxima and page sizes, from each vendor's documented limits.
- Whether a step's writes need their own `write-scope.ts` kinds, following existing connectors.
