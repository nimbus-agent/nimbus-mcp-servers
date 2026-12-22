import { z } from "zod";
import { type ConsentServer, createWriteToolRegistrar } from "../../../shared/consent-kit.ts";
import { hasControlChar } from "../../../shared/control-chars.ts";
import {
  type CostListPage,
  type CostRow,
  costWindow,
  MAX_EPOCH_MS,
} from "../../../shared/cost-kit.ts";
import type { JsonFetch } from "../../../shared/env-json-api.ts";
import {
  createRegisterSimpleTool,
  createZodToolRegistrar,
  mcpJsonResult as jsonResult,
} from "../../../shared/mcp-tool-kit.ts";
import { asRecord } from "../../../shared/search-filter.ts";
import {
  budgetCreateBody,
  budgetPreState,
  budgetRefusal,
  budgetUpdateBody,
  budgetUpdateRefusal,
  cloudzeroBudget,
} from "./budget.ts";
import {
  type CloudzeroClients,
  checkedNextCursor,
  cloudzeroClients,
  cursorArg,
  DEFAULT_LIMIT,
  filtersArg,
  groupDimensionArg,
  idArg,
  limitArg,
  orNotFound,
  required,
  requiredList,
  testMode,
  withQuery,
  withTestMode,
} from "./client.ts";
import { cloudzeroCostRow } from "./cost-row.ts";
import { cloudzeroInsight, EFFORTS, INSIGHT_STATUSES } from "./insight.ts";
import { cloudzeroRecommendation, RECOMMENDATION_STATUSES } from "./recommendation.ts";
import { type CloudzeroView, cloudzeroView } from "./view.ts";

/** Tool names exposed by this connector — for contract/introspection tests. */
export const CLOUDZERO_TOOL_NAMES = [
  "cloudzero_cost_list",
  "cloudzero_dimension_list",
  "cloudzero_view_list",
  "cloudzero_view_get",
  "cloudzero_budget_list",
  "cloudzero_budget_get",
  "cloudzero_insight_list",
  "cloudzero_insight_get",
  "cloudzero_recommendation_list",
  "cloudzero_recommendation_get",
  "cloudzero_budget_create",
  "cloudzero_budget_update",
  "cloudzero_budget_delete",
  "cloudzero_insight_update",
  "cloudzero_recommendation_update",
] as const;

/** The server the tools register on: the consent kit's shape plus the read registrar's. */
export type CloudzeroServer = ConsentServer & { tool: (...args: never) => unknown };

export interface CloudzeroDeps {
  readonly fetch?: JsonFetch;
  /** The clock, for the cost window. */
  readonly now?: () => number;
}

const DAY_MS = 86_400_000;

/** The UTC midnight after `ms`: a default end that stays the same for the rest of the day. */
function nextUtcMidnight(ms: number): number {
  return (Math.floor(ms / DAY_MS) + 1) * DAY_MS;
}

const COST_TYPES = [
  "real_cost",
  "billed_cost",
  "discounted_cost",
  "amortized_cost",
  "discounted_amortized_cost",
  "on_demand_cost",
  "invoiced_amortized_cost",
  "usage_amount",
] as const;

const epochMsArg = z.number().int().min(0).max(MAX_EPOCH_MS);

const TEST_MODE_NOTE =
  " While CLOUDZERO_TEST_KEY is set the request runs in CloudZero's test mode, which shows only what writes with the same test key made, and the answer carries `testMode: true`.";

export function registerCloudzeroTools(server: CloudzeroServer): void {
  registerCloudzeroToolsWith(server, {});
}

/** {@link registerCloudzeroTools} with the fetch seam injected, for tests. */
export function registerCloudzeroToolsWith(server: CloudzeroServer, deps: CloudzeroDeps): void {
  const reg = createZodToolRegistrar(createRegisterSimpleTool(server));
  const clients = cloudzeroClients(deps.fetch);
  const { testable, plain } = clients;
  const now = deps.now ?? Date.now;

  reg(
    "cloudzero_cost_list",
    "List CloudZero cost by UTC day (`GET /v2/billing/costs`, `granularity=daily`), as the shared cost row `{ date, amount, currency, groups }`. **CloudZero allows 60 calls a day** to this endpoint, shared with its AI-signals costs; a page fetched with `cursor` does not count. This tool asks for exactly one page per call and never pages on its own: `nextCursor` (null on the last page; a page holds up to 10,000 rows) goes back as `cursor`, with the same other arguments, within 24 hours (after that CloudZero answers 410 and the query must be run again). `sinceMs` and `untilMs` are epoch milliseconds; the start is moved back to UTC midnight, the end defaults to the next UTC midnight and the start to 7 days before the end, and a window may not exceed 366 days. `groupBy` takes up to 4 dimension ids from `cloudzero_dimension_list` (each row's `groups` follows that order; a `Tag:<key>` dimension is named `tag:<key>`, and a dimension a row lacks has value null). `filters` maps dimension ids to the values to keep, or, with a leading `!` on the id, to leave out. `costType` defaults to `real_cost`. `amount` is in the organization's billing currency, which CloudZero does not report, so `currency` is null. `skipped` counts rows whose day or amount could not be read. Needs the key scope `billing:read_costs`. Returns `{ items, nextCursor, skipped }`.",
    z.object({
      sinceMs: epochMsArg.optional(),
      untilMs: epochMsArg.optional(),
      groupBy: z.array(groupDimensionArg).max(4).optional(),
      filters: filtersArg.optional(),
      costType: z.enum(COST_TYPES).optional(),
      cursor: cursorArg.optional(),
    }),
    async (p) => {
      const nowMs = now();
      const window = costWindow(p.sinceMs, p.untilMs ?? nextUtcMidnight(nowMs), nowMs, {
        defaultDays: 7,
        maxDays: 366,
      });
      const groupBy = p.groupBy ?? [];
      const params = new URLSearchParams();
      params.set("start_date", new Date(window.startMs ?? window.endMs).toISOString());
      params.set("end_date", new Date(window.endMs).toISOString());
      params.set("granularity", "daily");
      params.set("cost_type", p.costType ?? "real_cost");
      for (const dimension of groupBy) params.append("group_by", dimension);
      if (p.filters !== undefined && Object.keys(p.filters).length > 0) {
        params.set("filters", JSON.stringify(p.filters));
      }
      if (p.cursor !== undefined) params.set("cursor", p.cursor);
      const endpoint = "/v2/billing/costs";
      const root = await plain.get(withQuery(endpoint, params));
      const items: CostRow[] = [];
      let skipped = 0;
      for (const raw of requiredList(root, "costs", endpoint)) {
        const row = cloudzeroCostRow(raw, groupBy);
        if (row === null) skipped++;
        else items.push(row);
      }
      const page: CostListPage<CostRow> = { items, nextCursor: checkedNextCursor(root), skipped };
      return jsonResult(page);
    },
  );

  reg(
    "cloudzero_dimension_list",
    "List the dimensions CloudZero cost can be grouped and filtered by (`GET /v2/billing/dimensions`): each `{ id, name }`, where `id` is what `cloudzero_cost_list` takes in `groupBy` and `filters` (e.g. `Service`, `Account`, `Tag:Name`, `CZ:Defined:ServiceDetail`). `includeHidden` adds the dimensions hidden in CostFormation. Needs the key scope `billing:read_dimensions`. Returns `{ items }`.",
    z.object({ includeHidden: z.boolean().optional() }),
    async (p) => {
      const params = new URLSearchParams();
      if (p.includeHidden === true) params.set("include_hidden", "true");
      const endpoint = "/v2/billing/dimensions";
      const root = await plain.get(withQuery(endpoint, params));
      return jsonResult({ items: requiredList(root, "dimensions", endpoint) });
    },
  );

  reg(
    "cloudzero_view_list",
    `List CloudZero Views (\`GET /v2/views\`): the saved cost views budgets are built on. Each item is \`{ id, name, principalDimension, filter, visibility, lastUpdated, notifications, alertRecipients }\`. A view's alert recipients are counted in \`alertRecipients\` (\`emailCount\`, \`slackChannelCount\`, \`includeAllOrganizers\`), never listed, and the users who made and own it are left out. \`filter\` is the view's dimension filter as CloudZero holds it (tag values included). \`limit\` is the page size (1 to 500, default 100); \`nextCursor\` goes back as \`cursor\` for the next page (null on the last). Needs the key scope \`views:read_views\`. Returns \`{ items, nextCursor, skipped }\`; \`skipped\` counts views with no id or name.${TEST_MODE_NOTE}`,
    z.object({ limit: limitArg, cursor: cursorArg.optional() }),
    async (p) => {
      const params = new URLSearchParams({ limit: String(p.limit ?? DEFAULT_LIMIT) });
      if (p.cursor !== undefined) params.set("cursor", p.cursor);
      const endpoint = "/v2/views";
      const root = await testable.get(withQuery(endpoint, params));
      const items: CloudzeroView[] = [];
      let skipped = 0;
      for (const raw of requiredList(root, "views", endpoint)) {
        const view = cloudzeroView(raw);
        if (view === null) skipped++;
        else items.push(view);
      }
      return jsonResult(withTestMode({ items, nextCursor: checkedNextCursor(root), skipped }));
    },
  );

  reg(
    "cloudzero_view_get",
    `Get one CloudZero View by its \`viewId\` (\`GET /v2/views/{viewId}\`), shaped as an item of \`cloudzero_view_list\`: its alert recipients are counted, never listed. Needs the key scope \`views:read_view\`.${TEST_MODE_NOTE}`,
    z.object({ viewId: idArg }),
    async (p) => {
      const endpoint = `/v2/views/${encodeURIComponent(p.viewId)}`;
      const root = await orNotFound(() => testable.get(endpoint), `no CloudZero view ${p.viewId}`);
      const view = cloudzeroView(required(root, "view", "/v2/views/{viewId}"));
      if (view === null) throw new Error(`CloudZero's view ${p.viewId} has no id or name`);
      return jsonResult(withTestMode(view));
    },
  );

  registerObjectReads(reg, clients, now);
  registerWrites(server, clients, now);
}

/** A fresh `cloudzero-idempotency-key`: CloudZero asks for one on every write. */
function idempotency(): Record<string, string> {
  return { "cloudzero-idempotency-key": crypto.randomUUID() };
}

/** The error for a write whose reply does not confirm it: it was sent, so a retry may repeat it. */
export function unconfirmed(what: string): Error {
  return new Error(
    `CloudZero's reply did not confirm ${what}; the change was sent, read it back before retrying`,
  );
}

const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

const monthlyLimitsArg = z
  .array(
    z.object({
      month: z.string().regex(MONTH_PATTERN, "a month as YYYY-MM"),
      amount: z.number().int().min(1).max(1e12),
    }),
  )
  .min(1)
  .max(60);

const alertsArg = z
  .array(z.object({ percent: z.number().int().min(1).max(100), enabled: z.boolean() }))
  .max(20);

const budgetNameArg = z.string().trim().min(1).max(255);

const ALERT_NOTE =
  "An enabled alert emails and messages the view's alert recipients (see `cloudzero_view_get`) when the month's spend reaches that percent of its limit.";

type WriteRegistrar = ReturnType<typeof createWriteToolRegistrar>;

function registerWrites(
  server: CloudzeroServer,
  clients: CloudzeroClients,
  now: () => number,
): void {
  const registerWriteTool = createWriteToolRegistrar(server, {
    connector: "cloudzero",
    scopeEnv: "NIMBUS_MCP_CLOUDZERO_WRITE_SCOPE",
    scopeKinds: ["view", "budget", "insight", "recommendation"],
  });
  // The registrar travels inside an object: the gateway's write scan follows that shape, not a
  // positional argument (scripts/write-registration-shape.test.ts).
  registerBudgetWrites({ registerWriteTool, clients, now });
  registerStatusWrites({ registerWriteTool, clients });
}

export const RECOMMENDATION_TEST_MODE_REFUSAL =
  "CloudZero documents no test mode for recommendations; unset CLOUDZERO_TEST_KEY to change a live recommendation";

/** Refuses a recommendation change while CLOUDZERO_TEST_KEY is set: it would reach live data. */
function recommendationRefusal(): string | undefined {
  return testMode() ? RECOMMENDATION_TEST_MODE_REFUSAL : undefined;
}

const reasonArg = z
  .string()
  .max(256)
  .refine((s) => !hasControlChar(s), "a reason with no control characters");

function registerStatusWrites({
  registerWriteTool,
  clients,
}: {
  registerWriteTool: WriteRegistrar;
  clients: CloudzeroClients;
}): void {
  const { testable, plain } = clients;

  /** The raw insight with `id`, or "no CloudZero insight <id>". */
  const readInsight = async (id: string): Promise<unknown> => {
    const root = await orNotFound(
      () => testable.get(`/v2/insights/${encodeURIComponent(id)}`),
      `no CloudZero insight ${id}`,
    );
    return required(root, "insight", "/v2/insights/{insightId}");
  };

  /** The raw recommendation with `id`, or "no CloudZero recommendation <id>" (on a 404 or 422). */
  const readRecommendation = async (id: string): Promise<unknown> => {
    const root = await orNotFound(
      () => plain.get(`/v2/optimize/recommendations/${encodeURIComponent(id)}`),
      `no CloudZero recommendation ${id}`,
      [404, 422],
    );
    return required(root, "recommendation", "/v2/optimize/recommendations/{recommendationId}");
  };

  registerWriteTool(
    "cloudzero_insight_update",
    {
      mutates: "cloudzero.insight.update",
      // The insight is recorded before the write; its earlier status can be set again.
      recoverable: false,
      capturePreState: async (p) => ({ ...cloudzeroInsight(await readInsight(p.insightId)) }),
      scopeTargetOf: (p) => ({ kind: "insight", value: p.insightId }),
    },
    `Set the status of a CloudZero Insight by its \`insightId\` (\`PATCH /v2/insights/{insightId}\`, sending the status alone): new, in_progress, on_hold, addressed or ignored. The status is the organization's, seen by everyone in CloudZero. The insight is read first, so an unknown id is refused. From 2027-01-01 CloudZero reports anomalies as incidents rather than insights. Needs the key scopes \`insights:read_insight\` and \`insights:update_insight\`. Returns \`{ ok, insight }\`, the insight after the change (null if CloudZero's reply could not be read; the change was still made).${TEST_MODE_NOTE}`,
    z.object({ insightId: idArg, status: z.enum(INSIGHT_STATUSES) }),
    async (p) => {
      await readInsight(p.insightId);
      const root = await testable.send(
        "PATCH",
        `/v2/insights/${encodeURIComponent(p.insightId)}`,
        { status: p.status },
        idempotency(),
      );
      return jsonResult(
        withTestMode({ ok: true, insight: cloudzeroInsight(asRecord(root)?.["insight"]) }),
      );
    },
  );

  registerWriteTool(
    "cloudzero_recommendation_update",
    {
      mutates: "cloudzero.recommendation.update",
      // The recommendation is recorded before the write; its earlier status can be set again.
      recoverable: false,
      capturePreState: async (p) => ({
        ...cloudzeroRecommendation(await readRecommendation(p.recommendationId)),
      }),
      scopeTargetOf: (p) => ({ kind: "recommendation", value: p.recommendationId }),
      refuseBefore: recommendationRefusal,
    },
    "Set the status of one CloudZero Optimize recommendation by its `recommendationId`: not_started, in_progress, addressed or ignored, with an optional `reason` (up to 256 characters) that CloudZero records in its activity log. Sent as CloudZero's bulk update (`PATCH /v2/optimize/recommendations`) naming this one recommendation. The status is the organization's, seen by everyone in CloudZero. The recommendation is read first, so an unknown id is refused. CloudZero documents no test mode for recommendations, so this is refused while CLOUDZERO_TEST_KEY is set. Needs the key scopes `optimize:get_recommendation` and `optimize:update_recommendations`. Returns `{ ok, recommendationId, status }`.",
    z.object({
      recommendationId: idArg,
      status: z.enum(RECOMMENDATION_STATUSES),
      reason: reasonArg.optional(),
    }),
    async (p) => {
      const refusal = recommendationRefusal();
      if (refusal !== undefined) throw new Error(refusal);
      await readRecommendation(p.recommendationId);
      const root = await plain.send(
        "PATCH",
        "/v2/optimize/recommendations",
        {
          recommendation_ids: [p.recommendationId],
          updates: { status: p.status },
          ...(p.reason === undefined ? {} : { reason: p.reason }),
        },
        idempotency(),
      );
      const ids = asRecord(root)?.["recommendation_ids"];
      if (!Array.isArray(ids) || ids.length !== 1 || ids[0] !== p.recommendationId) {
        throw unconfirmed(`recommendation ${p.recommendationId}`);
      }
      return jsonResult({ ok: true, recommendationId: p.recommendationId, status: p.status });
    },
  );
}

function registerBudgetWrites({
  registerWriteTool,
  clients,
  now,
}: {
  registerWriteTool: WriteRegistrar;
  clients: CloudzeroClients;
  now: () => number;
}): void {
  const { testable } = clients;

  /** The raw budget with `id`, or "no CloudZero budget <id>". */
  const readRawBudget = async (id: string): Promise<unknown> => {
    const root = await orNotFound(
      () => testable.get(`/v2/budgets/${encodeURIComponent(id)}`),
      `no CloudZero budget ${id}`,
    );
    return required(root, "budget", "/v2/budgets/{budgetId}");
  };
  const preState = async (p: { budgetId: string }) =>
    budgetPreState(await readRawBudget(p.budgetId));
  const written = (root: unknown) => cloudzeroBudget(asRecord(root)?.["budget"], now());

  registerWriteTool(
    "cloudzero_budget_create",
    {
      mutates: "cloudzero.budget.create",
      // A delete of the new budget undoes it.
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "view", value: p.viewId }),
      refuseBefore: budgetRefusal,
    },
    `Create a CloudZero budget on a View (\`POST /v2/budgets\`). \`name\` must be unique within the view. \`monthlyLimits\` sets the planned spend per month: 1 to 60 of \`{ month: "YYYY-MM", amount }\`, each month once, amounts in the organization's billing currency. \`alerts\` sets up to 20 thresholds \`{ percent, enabled }\` (1 to 100, each percent once). ${ALERT_NOTE} Needs the key scope \`budgets:create_budget\`. Returns \`{ ok, budget }\`, the new budget shaped as in \`cloudzero_budget_get\` (\`budget\` is null if CloudZero's reply could not be read; the budget was still created).${TEST_MODE_NOTE}`,
    z.object({
      name: budgetNameArg,
      viewId: idArg,
      monthlyLimits: monthlyLimitsArg,
      alerts: alertsArg.optional(),
    }),
    async (p) => {
      const refusal = budgetRefusal(p);
      if (refusal !== undefined) throw new Error(refusal);
      const root = await testable.send("POST", "/v2/budgets", budgetCreateBody(p), idempotency());
      return jsonResult(withTestMode({ ok: true, budget: written(root) }));
    },
  );

  registerWriteTool(
    "cloudzero_budget_update",
    {
      mutates: "cloudzero.budget.update",
      // The budget is recorded before the write, as CloudZero wrote it.
      recoverable: false,
      capturePreState: preState,
      scopeTargetOf: (p) => ({ kind: "budget", value: p.budgetId }),
      // Moving a budget to another view changes who its alerts reach: both must be in scope.
      scopeTargetsOf: (p) => [
        { kind: "budget", value: p.budgetId },
        ...(p.viewId === undefined ? [] : [{ kind: "view", value: p.viewId }]),
      ],
      refuseBefore: budgetUpdateRefusal,
    },
    `Change a CloudZero budget by its \`budgetId\` (\`PATCH /v2/budgets/{budgetId}\`): its \`name\`, its \`viewId\` (moving it to another view), \`monthlyLimits\` or \`alerts\`, shaped as in \`cloudzero_budget_create\`; give at least one. The budget is read first, and the months and alerts given are laid over the stored ones: a given month or percent replaces the stored one, and every other stays as it is. So an update never removes a month and cannot zero one (amounts are positive), and stopping an alert means setting \`enabled: false\`. CloudZero offers no version check: a change someone else makes between the read and the write is overwritten. ${ALERT_NOTE} Needs the key scopes \`budgets:read_budget\` and \`budgets:update_budget\`. Returns \`{ ok, budget }\`, the budget after the change (\`budget\` is null if CloudZero's reply could not be read; the change was still made).${TEST_MODE_NOTE}`,
    z.object({
      budgetId: idArg,
      name: budgetNameArg.optional(),
      viewId: idArg.optional(),
      monthlyLimits: monthlyLimitsArg.optional(),
      alerts: alertsArg.optional(),
    }),
    async (p) => {
      const refusal = budgetUpdateRefusal(p);
      if (refusal !== undefined) throw new Error(refusal);
      const read = await readRawBudget(p.budgetId);
      const root = await testable.send(
        "PATCH",
        `/v2/budgets/${encodeURIComponent(p.budgetId)}`,
        budgetUpdateBody(read, p),
        idempotency(),
      );
      return jsonResult(withTestMode({ ok: true, budget: written(root) }));
    },
  );

  registerWriteTool(
    "cloudzero_budget_delete",
    {
      mutates: "cloudzero.budget.delete",
      // CloudZero offers no way to restore a deleted budget; it can only be made again, under a
      // new id.
      recoverable: false,
      capturePreState: preState,
      scopeTargetOf: (p) => ({ kind: "budget", value: p.budgetId }),
    },
    `Delete a CloudZero budget by its \`budgetId\` (\`DELETE /v2/budgets/{budgetId}\`); CloudZero cannot restore it. The budget is read first, so an unknown id is refused rather than reported deleted. Needs the key scopes \`budgets:read_budget\` and \`budgets:delete_budget\`. Returns \`{ ok, budgetId }\`.${TEST_MODE_NOTE}`,
    z.object({ budgetId: idArg }),
    async (p) => {
      await readRawBudget(p.budgetId);
      const root = await testable.send(
        "DELETE",
        `/v2/budgets/${encodeURIComponent(p.budgetId)}`,
        undefined,
        idempotency(),
      );
      const reply = asRecord(root)?.["budget"];
      if (reply !== undefined && reply !== null && asRecord(reply)?.["id"] !== p.budgetId) {
        throw unconfirmed(`budget ${p.budgetId}`);
      }
      return jsonResult(withTestMode({ ok: true, budgetId: p.budgetId }));
    },
  );
}

/** The read registrar `createZodToolRegistrar` returns. */
type ReadRegistrar = ReturnType<typeof createZodToolRegistrar>;

/** Maps every item of a list, counting the ones `map` cannot read. */
function mapList<T>(
  raws: readonly unknown[],
  map: (raw: unknown) => T | null,
): { items: T[]; skipped: number } {
  const items: T[] = [];
  let skipped = 0;
  for (const raw of raws) {
    const item = map(raw);
    if (item === null) skipped++;
    else items.push(item);
  }
  return { items, skipped };
}

const BUDGET_SHAPE =
  "the shared budget `{ name, type, period, limit, unit, currency, actualSpend, forecastedSpend, startDate, endDate }` plus CloudZero's `id`, `viewId`, `monthlyLimits` (`{ month: \"YYYY-MM\", amount }`, ascending), `skippedMonths` (planned entries whose key is not a month), `alerts` (`{ percent, enabled }`: at that percent of the month's limit the view's recipients are alerted), `created` and `lastUpdated` (epochs, as CloudZero writes them). `type` is the cost type and `period` the granularity (monthly); `limit` and `actualSpend` are this month's planned and actual spend, `startDate` and `endDate` this UTC month. `unit`, `currency` and `forecastedSpend` are always null: CloudZero reports amounts in the organization's billing currency without naming it";

const INSIGHT_SHAPE =
  "`{ id, title, status, effort, category, costImpact, description, link, created, lastUpdated }`: `status` is one of new, in_progress, on_hold, addressed, ignored; `description` is cut at 2000 characters; `link` is kept only when it is an http(s) URL";

const RECOMMENDATION_SHAPE =
  "the shared recommendation `{ id, provider, accountId, service, resource, description, type, category, saving, resourcesAffected, createdAt, documentationUrl, status }` plus CloudZero's `effort`, `workItem`, `costImpactLast30Days` and `realizedSavingsLast30Days`. `saving` is the last 30 days' cost impact as a monthly figure; `description` is the title; `type` is the recommendation type id (e.g. CIR-AWS-00216); `status` is one of not_started, in_progress, addressed, ignored. CloudZero's own metadata, suggested actions and change reasons are left out";

function registerObjectReads(
  reg: ReadRegistrar,
  clients: CloudzeroClients,
  now: () => number,
): void {
  const { testable, plain } = clients;

  reg(
    "cloudzero_budget_list",
    `List CloudZero budgets (\`GET /v2/budgets?expand=current\`). Each item is ${BUDGET_SHAPE}. \`limit\` is the page size (1 to 500, default 100); \`nextCursor\` goes back as \`cursor\` (null on the last page). Needs the key scope \`budgets:read_budgets\`. Returns \`{ items, nextCursor, skipped }\`; \`skipped\` counts budgets with no id or name.${TEST_MODE_NOTE}`,
    z.object({ limit: limitArg, cursor: cursorArg.optional() }),
    async (p) => {
      const params = new URLSearchParams({
        expand: "current",
        limit: String(p.limit ?? DEFAULT_LIMIT),
      });
      if (p.cursor !== undefined) params.set("cursor", p.cursor);
      const endpoint = "/v2/budgets";
      const root = await testable.get(withQuery(endpoint, params));
      const nowMs = now();
      const page = mapList(requiredList(root, "budgets", endpoint), (raw) =>
        cloudzeroBudget(raw, nowMs),
      );
      return jsonResult(withTestMode({ ...page, nextCursor: checkedNextCursor(root) }));
    },
  );

  reg(
    "cloudzero_budget_get",
    `Get one CloudZero budget by its \`budgetId\` (\`GET /v2/budgets/{budgetId}?expand=current\`): ${BUDGET_SHAPE}. Needs the key scope \`budgets:read_budget\`.${TEST_MODE_NOTE}`,
    z.object({ budgetId: idArg }),
    async (p) => {
      const root = await orNotFound(
        () => testable.get(`/v2/budgets/${encodeURIComponent(p.budgetId)}?expand=current`),
        `no CloudZero budget ${p.budgetId}`,
      );
      const budget = cloudzeroBudget(required(root, "budget", "/v2/budgets/{budgetId}"), now());
      if (budget === null) throw new Error(`CloudZero's budget ${p.budgetId} has no id or name`);
      return jsonResult(withTestMode(budget));
    },
  );

  reg(
    "cloudzero_insight_list",
    `List CloudZero Insights (\`GET /v2/insights\`): cost anomalies CloudZero found and issues people filed. Each item is ${INSIGHT_SHAPE}. \`status\` and \`effort\` keep only the insights with one of the given values. From 2027-01-01 CloudZero reports anomalies as incidents, not insights, so new anomalies stop appearing here. \`limit\` is the page size (1 to 500, default 100); \`nextCursor\` goes back as \`cursor\`. Needs the key scope \`insights:read_insights\`. Returns \`{ items, nextCursor, skipped }\`.${TEST_MODE_NOTE}`,
    z.object({
      status: z.array(z.enum(INSIGHT_STATUSES)).max(5).optional(),
      effort: z.array(z.enum(EFFORTS)).max(4).optional(),
      limit: limitArg,
      cursor: cursorArg.optional(),
    }),
    async (p) => {
      const params = new URLSearchParams({ limit: String(p.limit ?? DEFAULT_LIMIT) });
      for (const status of p.status ?? []) params.append("status", status);
      for (const effort of p.effort ?? []) params.append("effort", effort);
      if (p.cursor !== undefined) params.set("cursor", p.cursor);
      const endpoint = "/v2/insights";
      const root = await testable.get(withQuery(endpoint, params));
      const page = mapList(requiredList(root, "insights", endpoint), cloudzeroInsight);
      return jsonResult(withTestMode({ ...page, nextCursor: checkedNextCursor(root) }));
    },
  );

  reg(
    "cloudzero_insight_get",
    `Get one CloudZero Insight by its \`insightId\` (\`GET /v2/insights/{insightId}\`): ${INSIGHT_SHAPE}. Needs the key scope \`insights:read_insight\`.${TEST_MODE_NOTE}`,
    z.object({ insightId: idArg }),
    async (p) => {
      const root = await orNotFound(
        () => testable.get(`/v2/insights/${encodeURIComponent(p.insightId)}`),
        `no CloudZero insight ${p.insightId}`,
      );
      const insight = cloudzeroInsight(required(root, "insight", "/v2/insights/{insightId}"));
      if (insight === null) throw new Error(`CloudZero's insight ${p.insightId} has no id`);
      return jsonResult(withTestMode(insight));
    },
  );

  reg(
    "cloudzero_recommendation_list",
    `List CloudZero Optimize recommendations (\`GET /v2/optimize/recommendations\`), largest cost impact first. Each item is ${RECOMMENDATION_SHAPE}. CloudZero leaves out recommendations worth under $1 over 30 days. \`status\` keeps only the given statuses. \`limit\` is the page size (1 to 1000, default 100); \`nextCursor\` goes back as \`cursor\` (CloudZero then ignores the other filters and keeps the first page's). Needs the key scope \`optimize:list_recommendations\`. CloudZero documents no test mode here: this reads live recommendations even while CLOUDZERO_TEST_KEY is set. Returns \`{ items, nextCursor, skipped }\`; \`skipped\` counts entries with no recommendation id (e.g. group rows).`,
    z.object({
      status: z.array(z.enum(RECOMMENDATION_STATUSES)).max(4).optional(),
      limit: z.number().int().min(1).max(1000).optional(),
      cursor: cursorArg.optional(),
    }),
    async (p) => {
      const params = new URLSearchParams({ limit: String(p.limit ?? DEFAULT_LIMIT) });
      for (const status of p.status ?? []) params.append("status", status);
      if (p.cursor !== undefined) params.set("cursor", p.cursor);
      const endpoint = "/v2/optimize/recommendations";
      const root = await plain.get(withQuery(endpoint, params));
      const page = mapList(
        requiredList(root, "recommendations", endpoint),
        cloudzeroRecommendation,
      );
      return jsonResult({ ...page, nextCursor: checkedNextCursor(root) });
    },
  );

  reg(
    "cloudzero_recommendation_get",
    `Get one CloudZero Optimize recommendation by its \`recommendationId\` (\`GET /v2/optimize/recommendations/{recommendationId}\`): ${RECOMMENDATION_SHAPE}. Needs the key scope \`optimize:get_recommendation\`. Reads the live recommendation even while CLOUDZERO_TEST_KEY is set.`,
    z.object({ recommendationId: idArg }),
    async (p) => {
      // Optimize documents only 200 and 422, no 404: either refusal reads as "no such
      // recommendation" (UNVERIFIED against a live account).
      const root = await orNotFound(
        () => plain.get(`/v2/optimize/recommendations/${encodeURIComponent(p.recommendationId)}`),
        `no CloudZero recommendation ${p.recommendationId}`,
        [404, 422],
      );
      const recommendation = cloudzeroRecommendation(
        required(root, "recommendation", "/v2/optimize/recommendations/{recommendationId}"),
      );
      if (recommendation === null) {
        throw new Error(`CloudZero's recommendation ${p.recommendationId} has no id`);
      }
      return jsonResult(recommendation);
    },
  );
}
