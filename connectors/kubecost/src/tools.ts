import { z } from "zod";
import type { ConsentServer } from "../../../shared/consent-kit.ts";
import { createJsonGetter, type JsonFetch } from "../../../shared/env-json-api.ts";
import {
  type AllocationApi,
  allocationJsonConfig,
  registerAllocationTools,
} from "../../../shared/k8s-allocation.ts";
import {
  createRegisterSimpleTool,
  createZodToolRegistrar,
  mcpJsonResult as jsonResult,
} from "../../../shared/mcp-tool-kit.ts";
import { asRecord } from "../../../shared/search-filter.ts";
import { alertStatusEntries, kubecostAlertConfig, kubecostAlertStatus } from "./alert.ts";
import { budgetData, kubecostBudget, scrubSecrets, throwOnFailingCode } from "./budget.ts";

/**
 * Kubecost (https://www.kubecost.com), reached at the owner's own cost-analyzer service
 * (KUBECOST_URL, default port 9090). The allocation read, the budget reads and the alert reads are
 * GETs. The reply shapes were written from Kubecost's published API pages (IBM, Kubecost Self
 * Hosted 2.x), not from a running instance (UNVERIFIED).
 */
export const KUBECOST_API: AllocationApi = {
  service: "kubecost",
  label: "Kubecost",
  urlEnv: "KUBECOST_URL",
  tokenEnv: "KUBECOST_TOKEN",
  path: "/model/allocation",
  idleParam: "idle",
  sendStep: false,
};

/** Tool names exposed by this connector — for contract/introspection tests. */
export const KUBECOST_TOOL_NAMES = [
  "kubecost_allocation_list",
  "kubecost_budget_list",
  "kubecost_budget_get",
  "kubecost_alert_list",
  "kubecost_alert_status_list",
] as const;

/** A budget id as Kubecost issues it; it reaches a query string and a body. */
export const BUDGET_ID = /^[A-Za-z0-9_-]{1,128}$/;

const budgetIdArg = z
  .string()
  .regex(BUDGET_ID, "a Kubecost budget id: letters, digits, '_' and '-' only, 1 to 128 characters");

const BUDGETS_PATH = "/model/budgets";
const BUDGET_PAGE_DEFAULT = 200;
const BUDGET_PAGE_MAX = 1000;
const PAGE_CURSOR = /^[1-9]\d{0,6}$/;

/** The server the tools register on: the consent kit's, as `createConnectorServer` builds it. */
export type KubecostServer = ConsentServer & { tool: (...args: never) => unknown };

/** The fetch seam a test may replace; the global `fetch` otherwise. */
export interface KubecostDeps {
  readonly fetch?: JsonFetch;
}

/** The HTTP status of an error the shared getter threw (`Kubecost <status>: …`), else undefined. */
function kubecostStatus(err: unknown): number | undefined {
  if (!(err instanceof Error)) return undefined;
  const m = /^Kubecost (?:[A-Z]+ \S+ )?(\d{3}):/.exec(err.message);
  return m?.[1] === undefined ? undefined : Number(m[1]);
}

/** Runs `fn`, rethrowing any error with its URLs and email addresses scrubbed. */
async function scrubbed<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof Error) throw new Error(scrubSecrets(err.message));
    throw err;
  }
}

export function registerKubecostTools(server: KubecostServer): void {
  registerKubecostToolsWith(server, {});
}

/** {@link registerKubecostTools} with the fetch seam injected, for tests. */
export function registerKubecostToolsWith(server: KubecostServer, deps: KubecostDeps): void {
  const reg = createZodToolRegistrar(createRegisterSimpleTool(server));
  registerAllocationTools(reg, KUBECOST_API);

  const config = allocationJsonConfig(KUBECOST_API, deps.fetch);
  const kubecostGet = createJsonGetter(config);

  /** Every budget record the service holds, as raw records. */
  const readBudgets = (): Promise<readonly unknown[]> =>
    scrubbed(async () => {
      let root: unknown;
      try {
        root = await kubecostGet(BUDGETS_PATH);
      } catch (err) {
        if (kubecostStatus(err) === 404) {
          throw new Error("this Kubecost has no budget API (404 on /model/budgets)");
        }
        throw err;
      }
      return budgetData(root, "Kubecost");
    });

  /** The raw record of the budget with `id`; "no Kubecost budget <id>" when none has it. */
  const readBudget = async (id: string): Promise<Record<string, unknown>> => {
    for (const raw of await readBudgets()) {
      const rec = asRecord(raw);
      if (rec?.["id"] === id) return rec;
    }
    throw new Error(`no Kubecost budget ${id}`);
  };

  reg(
    "kubecost_budget_list",
    "List Kubecost budgets (`GET /model/budgets`): recurring weekly or monthly spend limits on workloads. Kubecost returns every budget at once; this tool pages them: `limit` (default 200, at most 1000) is the page size, and `nextCursor` goes back as `cursor` for the next page (null on the last; each page asks the service again). Returns `{ items, nextCursor, skipped }`. Each item is the shared budget `{ name, type, period, limit, unit, currency, actualSpend, forecastedSpend, startDate, endDate }` plus Kubecost's `id`, `values` (the workload categories and names it covers, e.g. `{ namespace: [\"kubecost\"] }`), `intervalDay` (weekly: 0 = Sunday; monthly: day of the month), `kind` and `actions`. `type` is the budget type (allocations, asset, cloud, collections); `period` is the interval (weekly or monthly); `limit` is the spend limit and `actualSpend` the current window's spend; `startDate` and `endDate` are the current window's UTC days. `unit`, `currency` and `forecastedSpend` are always null: costs are in the currency the cluster's pricing is configured for, which the API does not report. Each action is `{ percentage, emailCount, slackWebhookCount, msTeamsWebhookCount, lastFired }`: its recipients are counted, never listed. `skipped` counts budgets with no id or name.",
    z.object({
      cursor: z.string().nullable().optional(),
      limit: z.number().int().min(1).max(BUDGET_PAGE_MAX).optional(),
    }),
    async (p) => {
      let offset = 0;
      if (p.cursor !== undefined && p.cursor !== null) {
        if (!PAGE_CURSOR.test(p.cursor)) {
          throw new Error("cursor must be the nextCursor of a previous page");
        }
        offset = Number(p.cursor);
      }
      const limit = p.limit ?? BUDGET_PAGE_DEFAULT;
      const items = [];
      let skipped = 0;
      for (const raw of await readBudgets()) {
        const budget = kubecostBudget(raw);
        if (budget === null) skipped++;
        else items.push(budget);
      }
      const page = items.slice(offset, offset + limit);
      const next = offset + limit;
      return jsonResult({
        items: page,
        nextCursor: next < items.length ? String(next) : null,
        skipped,
      });
    },
  );

  reg(
    "kubecost_budget_get",
    "Get one Kubecost budget by its `budgetId` (Kubecost has no single-budget read, so this reads `GET /model/budgets` and returns the one with that id). Returns the same shape as an item of `kubecost_budget_list`; its alert recipients are counted, never listed.",
    z.object({ budgetId: budgetIdArg }),
    async (p) => {
      const budget = kubecostBudget(await readBudget(p.budgetId));
      if (budget === null) throw new Error(`Kubecost returned no readable budget ${p.budgetId}`);
      return jsonResult(budget);
    },
  );

  reg(
    "kubecost_alert_list",
    "List the alerts configured in Kubecost (`GET /model/alerts/configs`). Alerts are set in the Kubecost UI or in Helm values (Helm wins: it overwrites UI-made alerts when the pod restarts); this connector reads them and never writes them. Returns `{ alerts, globalEmailCount, globalSlackWebhookSet, globalMsTeamsWebhookSet, skipped }`. Each alert is `{ id, type, window, aggregation, filter, threshold, efficiencyThreshold, spendThreshold, baselineWindow, relativeThreshold, costMetric, emailCount, slackWebhookSet, msTeamsWebhookSet }`: `type` is Kubecost's (budget, efficiency, recurringUpdate, spendChange, assetBudget, cloudReport, cloudCostBudget, health, diagnostic), a field the type does not use is null, and recipients are counted or flagged, never listed. `skipped` counts alerts with no type.",
    z.object({}),
    async () =>
      scrubbed(async () => {
        const root = await kubecostGet("/model/alerts/configs");
        throwOnFailingCode(root, "Kubecost");
        return jsonResult(kubecostAlertConfig(root));
      }),
  );

  reg(
    "kubecost_alert_status_list",
    "List Kubecost's scheduled alerts and when each runs (`GET /model/alerts/status`). Returns `{ items, skipped }`; each item is `{ type, window, aggregation, filter, scheduledOn, lastRun, nextRun, lastError }`, with any URL or email address in `filter` and `lastError` replaced by `<url>` or `<email>`, and `lastError` cut at 500 characters. `skipped` counts entries that are not objects.",
    z.object({}),
    async () =>
      scrubbed(async () => {
        const root = await kubecostGet("/model/alerts/status");
        throwOnFailingCode(root, "Kubecost");
        const items = [];
        let skipped = 0;
        for (const entry of alertStatusEntries(root, "Kubecost")) {
          const status = kubecostAlertStatus(entry);
          if (status === undefined) skipped++;
          else items.push(status);
        }
        return jsonResult({ items, skipped });
      }),
  );
}
