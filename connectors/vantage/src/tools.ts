import { fetchWithTimeout } from "@nimbus-dev/sdk/connector-kit";
import { z } from "zod";
import { type ConsentServer, createWriteToolRegistrar } from "../../../shared/consent-kit.ts";
import { type CostListPage, costWindow, utcDay } from "../../../shared/cost-kit.ts";
import { cursorListInputSchema } from "../../../shared/cursor-list-tool.ts";
import {
  createJsonGetter,
  createJsonSender,
  envAuthHeaders,
  type JsonFetch,
  optionalEnv,
} from "../../../shared/env-json-api.ts";
import { matchesResult, searchToolInputSchema } from "../../../shared/mcp-search-tool.ts";
import {
  createRegisterSimpleTool,
  createZodToolRegistrar,
  mcpJsonResult as jsonResult,
} from "../../../shared/mcp-tool-kit.ts";
import { asRecord } from "../../../shared/search-filter.ts";
import { vantageAnomalyAlert } from "./anomaly-alert.ts";
import {
  type BudgetWriteArgs,
  budgetBody,
  budgetRefusal,
  MAX_PERIODS,
  vantageBudget,
} from "./budget.ts";
import { effectiveGroupBy, vantageCostRow } from "./cost-row.ts";
import { vantageRecommendation } from "./recommendation.ts";
import { filterVantageRecommendations } from "./search-filter.ts";

/**
 * Vantage API v2 (https://api.vantage.sh/v2, OpenAPI 3.0.1). Every request is a GET except the
 * three budget writes, which go through the consent kit's write registrar.
 *
 * Every reply shape here was written from Vantage's published OpenAPI file, not from a live
 * account (UNVERIFIED against one). `Authorization: Bearer <token>` is from the authentication
 * docs page; the OpenAPI file declares only an `oauth2` scheme (UNVERIFIED against a live account).
 */
const API_BASE = "https://api.vantage.sh/v2";
const COSTS_PATH = "/v2/costs";

/** The documented maximum page size of GET /costs and GET /recommendations. */
const COSTS_PAGE_LIMIT = 5000;
const RECOMMENDATIONS_PAGE_LIMIT = 1000;

/** A page number the model may hand back: 1 to 999999, no sign, no leading zero. */
const PAGE_CURSOR = /^[1-9]\d{0,5}$/;

const MAX_EPOCH_MS = 253_402_300_799_999; // 9999-12-31T23:59:59.999Z

/** The documented maximum page size of GET /budgets and GET /anomaly_alerts. */
const BUDGETS_PAGE_LIMIT = 1000;

/**
 * A Vantage object token the model hands in (`bdgt_…`, `anmly_…`, `wrkspc_…`, `rprt_…`): letters,
 * digits, `_` and `-` only, so no path separator, dot segment, query or escape reaches the URL.
 * It is still `encodeURIComponent`-encoded where it goes into a path.
 */
export const TOKEN = /^[A-Za-z0-9_-]{1,64}$/;

/** A {@link TOKEN}-shaped schema. */
export const tokenArg = z
  .string()
  .regex(TOKEN, "a Vantage token: letters, digits, '_' and '-' only, 1 to 64 characters");

/**
 * A `YYYY-MM-DD` day that exists. The round trip matters: a bare parse turns `2026-02-30` into
 * March 2.
 */
const dayArg = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "a YYYY-MM-DD day")
  .refine((s) => utcDay(s) === s, "a calendar day that exists");

/**
 * A budget period a write sends; the amount is in the workspace's currency, or the usage unit. An
 * open end may be omitted or null, since a budget read reports it as null and an update takes the
 * read's periods back.
 */
const periodsArg = z
  .array(
    z.object({
      startDate: dayArg,
      endDate: dayArg.nullish().transform((d) => d ?? undefined),
      amount: z.number().positive().max(1e12),
    }),
  )
  .min(1)
  .max(MAX_PERIODS);

const budgetNameArg = z.string().trim().min(1).max(255);
const unitArg = z.string().trim().min(1).max(64);

/**
 * The HTTP status of an error the shared getter or sender threw (`Vantage <status>: …` or
 * `Vantage <METHOD> <path> <status>: …`), read from the anchored prefix only, so a body that
 * merely quotes a status is never mistaken for one. Undefined for any other error.
 */
export function vantageStatus(err: unknown): number | undefined {
  if (!(err instanceof Error)) return undefined;
  const m = /^Vantage (?:[A-Z]+ \S+ )?(\d{3}):/.exec(err.message);
  return m === null ? undefined : Number(m[1]);
}

/** `fn`'s result, with a 404 rethrown as `missing` (the message names what was asked for). */
export async function orNotFound<T>(fn: () => Promise<T>, missing: string): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (vantageStatus(err) === 404) throw new Error(missing);
    throw err;
  }
}

/** Tool names exposed by this connector — for contract/introspection tests. */
export const VANTAGE_TOOL_NAMES = [
  "vantage_cost_list",
  "vantage_recommendation_list",
  "vantage_cost_get",
  "vantage_search",
  "vantage_budget_list",
  "vantage_budget_get",
  "vantage_anomaly_alert_list",
  "vantage_anomaly_alert_get",
  "vantage_budget_create",
  "vantage_budget_update",
  "vantage_budget_delete",
] as const;

/** The two clock seams a test replaces. */
export interface VantageDeps {
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
}

const realDeps: VantageDeps = {
  now: () => Date.now(),
  sleep: (ms) =>
    new Promise<void>((resolve) => {
      setTimeout(resolve, ms);
    }),
};

/** A cursor (null, absent, or the previous `nextCursor`) as the page to request. */
function pageFromCursor(cursor: string | null | undefined): number {
  if (cursor === undefined || cursor === null) {
    return 1;
  }
  if (!PAGE_CURSOR.test(cursor)) {
    throw new Error("cursor must be the nextCursor of a previous page (a page number)");
  }
  return Number(cursor);
}

/**
 * `{ items, nextCursor, skipped }` from a reply: each entry of `key`'s array through `map`, a null
 * from `map` counted in `skipped`, and the next page number when `links.next` is a non-empty string
 * (R5). The link itself is never fetched.
 */
function mappedPageResult<T>(
  root: unknown,
  key: string,
  page: number,
  map: (raw: unknown) => T | null,
): ReturnType<typeof jsonResult> {
  const body = root !== null && typeof root === "object" ? (root as Record<string, unknown>) : {};
  const rows = body[key];
  const links = body["links"];
  const next =
    links !== null && typeof links === "object" ? (links as Record<string, unknown>)["next"] : null;
  const items: T[] = [];
  let skipped = 0;
  for (const raw of Array.isArray(rows) ? rows : []) {
    const item = map(raw);
    if (item === null) {
      skipped += 1;
    } else {
      items.push(item);
    }
  }
  const page_: CostListPage<T> = {
    items,
    nextCursor: typeof next === "string" && next !== "" ? String(page + 1) : null,
    skipped,
  };
  return jsonResult(page_);
}

/** `YYYY-MM-DD` of `ms` in UTC. */
function utcDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

const costListSchema = z.object({
  cursor: z.string().nullable().optional(),
  limit: z.number().int().min(1).max(COSTS_PAGE_LIMIT).optional(),
  sinceMs: z.number().int().min(0).max(MAX_EPOCH_MS).optional(),
  untilMs: z.number().int().min(0).max(MAX_EPOCH_MS).optional(),
});

/**
 * Minimum gap between two GET /costs requests. The docs give the Cost Report endpoints 5 requests
 * per 5 s (and 1,000 per hour overall); whether /costs counts toward the first is UNVERIFIED, so
 * the connector paces it regardless.
 */
const COSTS_MIN_GAP_MS = 1200;

/** The reply to a 429 as an error: names the reset time from `x-rate-limit-reset` (unix seconds). */
function rateLimitError(reset: string | null): Error {
  const seconds = reset === null || reset.trim() === "" ? Number.NaN : Number(reset);
  const known = Number.isFinite(seconds) && seconds > 0 && seconds < MAX_EPOCH_MS / 1000;
  return new Error(
    known
      ? `Vantage 429: rate limited; the limit resets at ${new Date(seconds * 1000).toISOString()}`
      : "Vantage 429: rate limited; the reset time is unknown",
  );
}

/**
 * The transport handed to the JSON getter. It spaces GET /costs requests at least
 * {@link COSTS_MIN_GAP_MS} apart (the slot is reserved before the wait, so concurrent calls queue),
 * and turns the first 429 on any endpoint into an error naming the reset time. A 429 is never
 * retried and its body is never read, so nothing the server echoes reaches the caller.
 * `x-rate-limit-reset` is from Vantage's rate-limiting docs page, not the OpenAPI file (UNVERIFIED).
 */
function vantageFetch(deps: VantageDeps): JsonFetch {
  let nextCostSlot = Number.NEGATIVE_INFINITY;
  return async (url, init) => {
    if (new URL(url).pathname === COSTS_PATH) {
      const now = deps.now();
      const slot = Math.max(now, nextCostSlot);
      nextCostSlot = slot + COSTS_MIN_GAP_MS;
      if (slot > now) {
        await deps.sleep(slot - now);
      }
    }
    const res = await fetchWithTimeout(url, init);
    if (res.status === 429) {
      throw rateLimitError(res.headers.get("x-rate-limit-reset"));
    }
    return res;
  };
}

/** The server the tools register on: the consent kit's, as `createConnectorServer` builds it. */
export type VantageServer = ConsentServer & { tool: (...args: never) => unknown };

export function registerVantageTools(server: VantageServer): void {
  registerVantageToolsWith(server, realDeps);
}

/** {@link registerVantageTools} with the clock seams injected, for tests. */
export function registerVantageToolsWith(server: VantageServer, deps: VantageDeps): void {
  const reg = createZodToolRegistrar(createRegisterSimpleTool(server));
  const registerWriteTool = createWriteToolRegistrar(server, {
    connector: "vantage",
    scopeEnv: "NIMBUS_MCP_VANTAGE_WRITE_SCOPE",
    scopeKinds: ["budget", "workspace"],
  });
  const api = {
    base: API_BASE,
    label: "Vantage",
    headers: envAuthHeaders({ env: "VANTAGE_API_TOKEN" }),
    fetch: vantageFetch(deps),
  };
  const vantageGet = createJsonGetter(api);
  const vantageSend = createJsonSender(api);

  reg(
    "vantage_cost_list",
    "List Vantage costs (`GET /costs`), binned by day, one page per call. `sinceMs` / `untilMs` (epoch milliseconds; UTC dates are sent) bound the range, and `untilMs` defaults to now. Rows are grouped by VANTAGE_GROUP_BY, else by the saved cost report's groupings when VANTAGE_COST_REPORT_TOKEN is set, else by provider, service and account_id. With no cost report token the request sends `filter=()` (all costs in the workspace). Returns `{ items, nextCursor, skipped }`: pass `nextCursor` back as `cursor` for the next page; it is null on the last page. Each item is the shared cost row `{ date, amount, currency, groups, breakdown? }`: `date` is the UTC day, `amount` a number, `currency` the three-letter code or null, `groups` the row's dimensions as `{ name, value }` in grouping order (VANTAGE_GROUP_BY's or the default's first, then the rest by name; a requested `tag:<key>` the row does not carry has value null), and `breakdown` any numeric `*_cost` / `*_amount` fields. `skipped` counts the costs on the page with no readable day or amount; such a cost is never returned. At most one request per 1.2 s; the first 429 ends the call.",
    costListSchema,
    async (p) => {
      const page = pageFromCursor(p.cursor);
      const reportToken = optionalEnv("VANTAGE_COST_REPORT_TOKEN", "");
      const workspaceToken = optionalEnv("VANTAGE_WORKSPACE_TOKEN", "");
      const groupBy = effectiveGroupBy(optionalEnv("VANTAGE_GROUP_BY", ""), reportToken);
      // A saved report with no VANTAGE_GROUP_BY keeps its own groupings: none are sent.
      const groupings = groupBy.length > 0 ? groupBy.join(",") : undefined;
      // The start stays open when sinceMs is absent, so a saved report keeps its own date range.
      const window = costWindow(p.sinceMs, p.untilMs, deps.now(), { defaultDays: null });
      const search = new URLSearchParams();
      if (reportToken !== "") {
        search.set("cost_report_token", reportToken);
      } else {
        // Vantage answers 400 ("cost_report_token, filter are missing") when neither is sent.
        // `filter=()` is an empty VQL filter, i.e. all costs in the workspace. Verified against
        // one live account whose only data was one provider; not yet seen across several providers.
        search.set("filter", "()");
      }
      if (workspaceToken !== "") {
        search.set("workspace_token", workspaceToken);
      }
      if (window.startMs !== null) {
        search.set("start_date", utcDate(window.startMs));
      }
      search.set("end_date", utcDate(window.endMs));
      search.set("date_bin", "day");
      if (groupings !== undefined) {
        search.set("groupings", groupings);
      }
      search.set("limit", String(p.limit ?? COSTS_PAGE_LIMIT));
      search.set("page", String(page));
      return mappedPageResult(
        await vantageGet(`/costs?${search.toString()}`),
        "costs",
        page,
        (raw) => vantageCostRow(raw, groupBy),
      );
    },
  );

  /** The recommendations query: active only, in this workspace when VANTAGE_WORKSPACE_TOKEN is set. */
  const recommendationQuery = (limit: number, page?: number): string => {
    const search = new URLSearchParams({ status: "active", limit: String(limit) });
    const workspaceToken = optionalEnv("VANTAGE_WORKSPACE_TOKEN", "");
    if (workspaceToken !== "") {
      search.set("workspace_token", workspaceToken);
    }
    if (page !== undefined) {
      search.set("page", String(page));
    }
    return search.toString();
  };

  reg(
    "vantage_recommendation_list",
    "List Vantage's ACTIVE cost-saving recommendations (`GET /recommendations?status=active`), one page per call. Returns `{ items, nextCursor, skipped }`: pass `nextCursor` back as `cursor` for the next page; it is null on the last page. Each item is the shared recommendation `{ id, provider, accountId, service, resource, description, type, category, saving: { amount, period, currency }, resourcesAffected, createdAt, documentationUrl, status }`, where `id` is Vantage's token and `saving` is a monthly figure (`period` is `month`) in the workspace's currency. `skipped` counts recommendations with no token.",
    cursorListInputSchema(RECOMMENDATIONS_PAGE_LIMIT),
    async (p) => {
      const page = pageFromCursor(p.cursor);
      const query = recommendationQuery(p.limit ?? RECOMMENDATIONS_PAGE_LIMIT, page);
      return mappedPageResult(
        await vantageGet(`/recommendations?${query}`),
        "recommendations",
        page,
        vantageRecommendation,
      );
    },
  );

  reg(
    "vantage_cost_get",
    "Fetch one Vantage cost report definition by token (`GET /cost_reports/{id}`): its title, workspace, saved groupings, filter and date range. Returns the raw Vantage body. Throws when no such report exists.",
    z.object({ id: z.string().min(1) }),
    async (p) => jsonResult(await vantageGet(`/cost_reports/${encodeURIComponent(p.id)}`)),
  );

  reg(
    "vantage_search",
    "Substring search across Vantage's first 1000 active recommendations. Matches the query against description, type, service, provider and category (case-insensitive). Returns a `{ matches: [...] }` envelope of shared recommendations, shaped as in `vantage_recommendation_list`.",
    searchToolInputSchema(200),
    async (p) => {
      const root = await vantageGet(
        `/recommendations?${recommendationQuery(RECOMMENDATIONS_PAGE_LIMIT)}`,
      );
      const rows =
        root !== null && typeof root === "object"
          ? (root as Record<string, unknown>)["recommendations"]
          : undefined;
      const recommendations = (Array.isArray(rows) ? rows : []).flatMap((raw) => {
        const rec = vantageRecommendation(raw);
        return rec === null ? [] : [rec];
      });
      return matchesResult(recommendations, filterVantageRecommendations, p);
    },
  );

  /** Today's UTC day, which a budget's current period is judged against. */
  const today = (): string => utcDate(deps.now());

  reg(
    "vantage_budget_list",
    "List Vantage budgets (`GET /budgets`), one page per call, in the workspace VANTAGE_WORKSPACE_TOKEN names when it is set. Returns `{ items, nextCursor, skipped }`: pass `nextCursor` back as `cursor` for the next page; it is null on the last page. Each item is the shared budget `{ name, type, period, limit, unit, currency, actualSpend, forecastedSpend, startDate, endDate }` plus Vantage's `token`, `costReportToken`, `workspaceToken`, every `periods` entry `{ startDate, endDate, amount }` and the `cadence` `{ startsAt, intervalCount, intervalUnit }`. `limit`, `startDate` and `endDate` describe the CURRENT period: the one covering today (UTC), else the next one to start, else the latest past one. `period` is the cadence as `<count> <unit>` (e.g. `1 month`). `currency` and `forecastedSpend` are always null: Vantage budgets carry neither. The list omits Vantage's performance series, so `actualSpend` is null here; `vantage_budget_get` reads it. `skipped` counts budgets with no token or name.",
    cursorListInputSchema(BUDGETS_PAGE_LIMIT),
    async (p) => {
      const page = pageFromCursor(p.cursor);
      const search = new URLSearchParams({
        limit: String(p.limit ?? BUDGETS_PAGE_LIMIT),
        page: String(page),
      });
      const workspaceToken = optionalEnv("VANTAGE_WORKSPACE_TOKEN", "");
      if (workspaceToken !== "") {
        search.set("workspace_token", workspaceToken);
      }
      const day = today();
      return mappedPageResult(
        await vantageGet(`/budgets?${search.toString()}`),
        "budgets",
        page,
        (raw) => vantageBudget(raw, day),
      );
    },
  );

  reg(
    "vantage_budget_get",
    "Fetch one Vantage budget by token (`GET /budgets/{budgetToken}?include_performance=true`), shaped as in `vantage_budget_list`, with `actualSpend` read from Vantage's performance series: the actual spend on the latest day inside the current period. Throws when no such budget exists.",
    z.object({ budgetToken: tokenArg }),
    async (p) => {
      const raw = await orNotFound(
        () => vantageGet(`/budgets/${encodeURIComponent(p.budgetToken)}?include_performance=true`),
        `no Vantage budget ${p.budgetToken}`,
      );
      const budget = vantageBudget(raw, today());
      if (budget === null) {
        throw new Error(`Vantage returned no readable budget ${p.budgetToken}`);
      }
      return jsonResult(budget);
    },
  );

  reg(
    "vantage_anomaly_alert_list",
    "List Vantage cost anomaly alerts (`GET /anomaly_alerts`), one page per call. `sinceMs` / `untilMs` (epoch milliseconds, sent as UTC timestamps) bound when the alerts were raised; each is sent only when given. `provider`, `service` and `costReportToken` narrow the list to one provider, one service or one cost report. Returns `{ items, nextCursor, skipped }`: pass `nextCursor` back as `cursor` for the next page; it is null on the last page. Each item is `{ token, createdAt, alertedAt, category, provider, service, amount, previousAmount, sevenDayAverage, status, feedback, resources, costReportToken }`: `amount` is the anomalous cost, `previousAmount` and `sevenDayAverage` what it is compared with, all numbers in the workspace's currency or null. `status` and `feedback` are Vantage's own values, verbatim; this connector cannot change an alert's status. `skipped` counts alerts with no token.",
    z.object({
      cursor: z.string().nullable().optional(),
      limit: z.number().int().min(1).max(BUDGETS_PAGE_LIMIT).optional(),
      sinceMs: z.number().int().min(0).max(MAX_EPOCH_MS).optional(),
      untilMs: z.number().int().min(0).max(MAX_EPOCH_MS).optional(),
      provider: z.string().min(1).max(100).optional(),
      service: z.string().min(1).max(100).optional(),
      costReportToken: tokenArg.optional(),
    }),
    async (p) => {
      const page = pageFromCursor(p.cursor);
      if (p.sinceMs !== undefined && p.untilMs !== undefined && p.sinceMs > p.untilMs) {
        throw new Error("sinceMs must not be after untilMs");
      }
      const search = new URLSearchParams({
        limit: String(p.limit ?? BUDGETS_PAGE_LIMIT),
        page: String(page),
      });
      if (p.sinceMs !== undefined) search.set("start_date", new Date(p.sinceMs).toISOString());
      if (p.untilMs !== undefined) search.set("end_date", new Date(p.untilMs).toISOString());
      if (p.provider !== undefined) search.set("provider", p.provider);
      if (p.service !== undefined) search.set("service", p.service);
      if (p.costReportToken !== undefined) search.set("cost_report_token", p.costReportToken);
      return mappedPageResult(
        await vantageGet(`/anomaly_alerts?${search.toString()}`),
        "anomaly_alerts",
        page,
        vantageAnomalyAlert,
      );
    },
  );

  reg(
    "vantage_anomaly_alert_get",
    "Fetch one Vantage cost anomaly alert by token (`GET /anomaly_alerts/{alertToken}`), shaped as in `vantage_anomaly_alert_list`. `status` is Vantage's own value; this connector has no status write. Throws when no such alert exists.",
    z.object({ alertToken: tokenArg }),
    async (p) => {
      const raw = await orNotFound(
        () => vantageGet(`/anomaly_alerts/${encodeURIComponent(p.alertToken)}`),
        `no Vantage anomaly alert ${p.alertToken}`,
      );
      const alert = vantageAnomalyAlert(raw);
      if (alert === null) {
        throw new Error(`Vantage returned no readable anomaly alert ${p.alertToken}`);
      }
      return jsonResult(alert);
    },
  );

  /**
   * One write. A 403 names the Write scope (a read-only token is the usual cause); a 404 names the
   * budget when `missing` is given. Nothing is retried: Vantage has no idempotency key.
   */
  const write = async (
    method: "POST" | "PUT" | "DELETE",
    path: string,
    body: unknown,
    missing?: string,
  ): Promise<unknown> => {
    try {
      return await vantageSend(method, path, body);
    } catch (err) {
      const status = vantageStatus(err);
      if (status === 403 && err instanceof Error) {
        const snippet = err.message.slice(err.message.indexOf(": ") + 2);
        throw new Error(
          `Vantage refused the write (403): the API token needs the Write scope, or access to this workspace. ${snippet}`,
        );
      }
      if (status === 404 && missing !== undefined) throw new Error(missing);
      throw err;
    }
  };

  const budgetPath = (token: string): string => `/budgets/${encodeURIComponent(token)}`;

  /** The budget as Vantage holds it, for the audit's pre-state: no performance series. */
  const budgetPreState = async (p: { budgetToken: string }): Promise<Record<string, unknown>> =>
    asRecord(await vantageGet(budgetPath(p.budgetToken))) ?? {};

  /** The create's workspace: the argument, else VANTAGE_WORKSPACE_TOKEN, else "". */
  const createWorkspace = (p: { workspaceToken?: string | undefined }): string =>
    p.workspaceToken ?? optionalEnv("VANTAGE_WORKSPACE_TOKEN", "");

  const createRefusal = (p: BudgetWriteArgs & { workspaceToken?: string | undefined }) =>
    budgetRefusal(p, "create", createWorkspace(p));
  const updateRefusal = (p: BudgetWriteArgs) => budgetRefusal(p, "update");

  registerWriteTool(
    "vantage_budget_create",
    {
      mutates: "vantage.budget.create",
      // A delete of the new budget undoes it.
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "workspace", value: createWorkspace(p) }),
      refuseBefore: createRefusal,
    },
    "Create a Vantage budget (`POST /budgets`) in a workspace: `workspaceToken`, else VANTAGE_WORKSPACE_TOKEN (one of them must be set). `periods` are the budget's amounts, each `{ startDate, endDate?, amount }` with `YYYY-MM-DD` days (UTC), no two overlapping (sharing only a boundary day is allowed), an omitted end meaning open-ended; `amount` is in the workspace's currency, or in `unit` for a usage budget. `type` is `cost` (Vantage's default) or `usage`, and `unit` is only for a usage budget. `costReportToken` ties the budget to a cost report's filter. `cadence` (`{ startsAt, intervalCount, intervalUnit: day|week|month|year }`) makes Vantage repeat the periods, and cannot be changed after creation. Needs a Vantage API token with the Write scope. Returns `{ ok, budget }`, the created budget shaped as in `vantage_budget_get` (`budget` is null if Vantage's reply could not be read; the budget was still created).",
    z.object({
      name: budgetNameArg,
      workspaceToken: tokenArg.optional(),
      costReportToken: tokenArg.optional(),
      type: z.enum(["cost", "usage"]).optional(),
      unit: unitArg.optional(),
      periods: periodsArg,
      cadence: z
        .object({
          startsAt: dayArg,
          intervalCount: z.number().int().min(1).max(366),
          intervalUnit: z.enum(["day", "week", "month", "year"]),
        })
        .optional(),
    }),
    async (p) => {
      const refusal = createRefusal(p);
      if (refusal !== undefined) throw new Error(refusal);
      const raw = await write("POST", "/budgets", budgetBody(p, createWorkspace(p)));
      return jsonResult({ ok: true, budget: vantageBudget(raw, today()) });
    },
  );

  registerWriteTool(
    "vantage_budget_update",
    {
      mutates: "vantage.budget.update",
      // Whether `periods` replaces Vantage's list or merges into it is UNVERIFIED, so the old
      // budget is recorded before the write and the update is not claimed undoable.
      recoverable: false,
      capturePreState: budgetPreState,
      scopeTargetOf: (p) => ({ kind: "budget", value: p.budgetToken }),
      refuseBefore: updateRefusal,
    },
    "Change a Vantage budget (`PUT /budgets/{budgetToken}`): its `name`, its `costReportToken`, or its `periods` (shaped as in `vantage_budget_create`). Give at least one; a field not given is left as it is. Send the COMPLETE period list: whether Vantage replaces the list or merges into it is not documented. The type, unit and cadence cannot be changed here. Needs a Vantage API token with the Write scope. Returns `{ ok, budget }`, the budget after the change (`budget` is null if Vantage's reply could not be read; the change was still made).",
    z.object({
      budgetToken: tokenArg,
      name: budgetNameArg.optional(),
      costReportToken: tokenArg.optional(),
      periods: periodsArg.optional(),
    }),
    async (p) => {
      const refusal = updateRefusal(p);
      if (refusal !== undefined) throw new Error(refusal);
      const raw = await write(
        "PUT",
        budgetPath(p.budgetToken),
        budgetBody(p),
        `no Vantage budget ${p.budgetToken}`,
      );
      return jsonResult({ ok: true, budget: vantageBudget(raw, today()) });
    },
  );

  registerWriteTool(
    "vantage_budget_delete",
    {
      mutates: "vantage.budget.delete",
      recoverable: false,
      capturePreState: budgetPreState,
      scopeTargetOf: (p) => ({ kind: "budget", value: p.budgetToken }),
    },
    "Delete a Vantage budget (`DELETE /budgets/{budgetToken}`). It cannot be undone here; the budget as it was is recorded before the delete. Needs a Vantage API token with the Write scope. Returns `{ ok, budgetToken }`.",
    z.object({ budgetToken: tokenArg }),
    async (p) => {
      await write(
        "DELETE",
        budgetPath(p.budgetToken),
        undefined,
        `no Vantage budget ${p.budgetToken}`,
      );
      return jsonResult({ ok: true, budgetToken: p.budgetToken });
    },
  );
}
