import { z } from "zod";
import { type ConsentServer, createWriteToolRegistrar } from "../../../shared/consent-kit.ts";
import { hasControlChar } from "../../../shared/control-chars.ts";
import {
  createJsonGetter,
  createJsonSender,
  type JsonFetch,
  jsonApiStatus,
} from "../../../shared/env-json-api.ts";
import {
  type AllocationApi,
  allocationHost,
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
import {
  type BudgetWriteArgs,
  budgetData,
  budgetRefusal,
  createBody,
  hasMaskedRecipient,
  intervalDayRefusal,
  kubecostBudget,
  scrubSecrets,
  throwOnFailingCode,
  throwOnRefusedWrite,
  updateBody,
  writtenBudget,
} from "./budget.ts";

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
  "kubecost_budget_create",
  "kubecost_budget_update",
  "kubecost_budget_delete",
] as const;

/** A budget id as Kubecost issues it; it reaches a query string and a body. */
export const BUDGET_ID = /^[A-Za-z0-9_-]{1,128}$/;

const budgetIdArg = z
  .string()
  .regex(BUDGET_ID, "a Kubecost budget id: letters, digits, '_' and '-' only, 1 to 128 characters");

/** A workload category: `namespace`, `cluster`, `label:<name>` and the like. */
const CATEGORY = /^[A-Za-z][A-Za-z0-9_.:/-]{0,252}$/;

const valuesArg = z
  .record(
    z.string().regex(CATEGORY, "a workload category such as namespace, cluster or label:<name>"),
    z
      .array(
        z
          .string()
          .min(1)
          .max(253)
          .refine((s) => !hasControlChar(s), "a name with no control characters"),
      )
      .min(1)
      .max(50),
  )
  .refine((r) => {
    const n = Object.keys(r).length;
    return n >= 1 && n <= 20;
  }, "values takes 1 to 20 categories");

const budgetNameArg = z.string().trim().min(1).max(255);
const intervalArg = z.enum(["weekly", "monthly"]);
const intervalDayArg = z.number().int().min(0).max(31);
const spendLimitArg = z.number().int().positive().max(1e12);

const BUDGETS_PATH = "/model/budgets";
const BUDGET_PATH = "/model/budget";
const BUDGET_PAGE_DEFAULT = 200;
const BUDGET_PAGE_MAX = 1000;
const PAGE_CURSOR = /^[1-9]\d{0,6}$/;

/** The server the tools register on: the consent kit's, as `createConnectorServer` builds it. */
export type KubecostServer = ConsentServer & { tool: (...args: never) => unknown };

/** The read registrar `createZodToolRegistrar` returns. */
type ReadRegistrar = ReturnType<typeof createZodToolRegistrar>;

/** The fetch seam a test may replace; the global `fetch` otherwise. */
export interface KubecostDeps {
  readonly fetch?: JsonFetch;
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

  const registerWriteTool = createWriteToolRegistrar(server, {
    connector: "kubecost",
    scopeEnv: "NIMBUS_MCP_KUBECOST_WRITE_SCOPE",
    scopeKinds: ["budget", "instance"],
  });
  const config = allocationJsonConfig(KUBECOST_API, deps.fetch);
  const get = createJsonGetter(config);
  const send = createJsonSender(config);

  registerBudgetReads(reg, get);
  registerAlertReads(reg, get);
  // The registrar travels inside an object: the gateway's write scan follows that shape, not a
  // positional argument (scripts/write-registration-shape.test.ts).
  const parts: BudgetWriteParts = { registerWriteTool, get, send };
  registerBudgetCreate(parts);
  registerBudgetUpdate(parts);
  registerBudgetDelete(parts);
}

type Getter = ReturnType<typeof createJsonGetter>;

interface BudgetWriteParts {
  readonly registerWriteTool: ReturnType<typeof createWriteToolRegistrar>;
  readonly get: Getter;
  readonly send: ReturnType<typeof createJsonSender>;
}

/** Every budget record the service holds, as raw records. */
function readBudgets(get: Getter): Promise<readonly unknown[]> {
  return scrubbed(async () => {
    let root: unknown;
    try {
      root = await get(BUDGETS_PATH);
    } catch (err) {
      if (jsonApiStatus(KUBECOST_API.label, err) === 404) {
        throw new Error("this Kubecost has no budget API (404 on /model/budgets)");
      }
      throw err;
    }
    return budgetData(root, "Kubecost");
  });
}

/** The raw record of the budget with `id`; "no Kubecost budget <id>" when none has it. */
async function readBudget(get: Getter, id: string): Promise<Record<string, unknown>> {
  for (const raw of await readBudgets(get)) {
    const rec = asRecord(raw);
    if (rec?.["id"] === id) return rec;
  }
  throw new Error(`no Kubecost budget ${id}`);
}

/** The budget as this connector shows it, for the audit log: no recipient is in it. */
function budgetPreStateRead(get: Getter) {
  return async (p: { budgetId: string }): Promise<Record<string, unknown>> => {
    const budget = kubecostBudget(await readBudget(get, p.budgetId));
    return budget === null ? {} : { ...budget };
  };
}

function registerBudgetReads(reg: ReadRegistrar, get: Getter): void {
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
      for (const raw of await readBudgets(get)) {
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
      const budget = kubecostBudget(await readBudget(get, p.budgetId));
      if (budget === null) throw new Error(`Kubecost returned no readable budget ${p.budgetId}`);
      return jsonResult(budget);
    },
  );
}

function registerAlertReads(reg: ReadRegistrar, get: Getter): void {
  reg(
    "kubecost_alert_list",
    "List the alerts configured in Kubecost (`GET /model/alerts/configs`). Alerts are set in the Kubecost UI or in Helm values (Helm wins: it overwrites UI-made alerts when the pod restarts); this connector reads them and never writes them. Returns `{ alerts, globalEmailCount, globalSlackWebhookSet, globalMsTeamsWebhookSet, skipped }`. Each alert is `{ id, type, window, aggregation, filter, threshold, efficiencyThreshold, spendThreshold, baselineWindow, relativeThreshold, costMetric, emailCount, slackWebhookSet, msTeamsWebhookSet }`: `type` is Kubecost's (budget, efficiency, recurringUpdate, spendChange, assetBudget, cloudReport, cloudCostBudget, health, diagnostic), a field the type does not use is null, and recipients are counted or flagged, never listed. `skipped` counts alerts with no type.",
    z.object({}),
    async () =>
      scrubbed(async () => {
        const root = await get("/model/alerts/configs");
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
        const root = await get("/model/alerts/status");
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

function registerBudgetCreate({ registerWriteTool, send }: BudgetWriteParts): void {
  const createRefusal = (p: BudgetWriteArgs) => budgetRefusal(p, "create");

  registerWriteTool(
    "kubecost_budget_create",
    {
      mutates: "kubecost.budget.create",
      // A delete of the new budget undoes it.
      recoverable: true,
      scopeTargetOf: () => ({ kind: "instance", value: allocationHost(KUBECOST_API.urlEnv) }),
      refuseBefore: createRefusal,
    },
    'Create a Kubecost budget (`POST /model/budget`): a recurring spend limit on workloads. `values` names what it covers, as workload categories and their names (e.g. `{ namespace: ["payments"] }` or `{ cluster: ["prod"] }`). `budgetType` is allocations (Kubernetes workloads), asset, cloud or collections. `interval` is weekly or monthly, and `intervalDay` the day it resets: weekly 0 (Sunday) to 6, monthly 1 to 31 (required for a monthly budget). `spendLimit` is a whole number in the currency the cluster\'s pricing is configured for. Alert actions (emails, Slack or Teams webhooks) are not set here; add them in the Kubecost UI. Returns `{ ok, budget }`, the new budget shaped as in `kubecost_budget_get` (`budget` is null if Kubecost\'s reply could not be read; the budget was still created).',
    z.object({
      name: budgetNameArg,
      budgetType: z.enum(["allocations", "asset", "cloud", "collections"]),
      values: valuesArg,
      interval: intervalArg,
      intervalDay: intervalDayArg.optional(),
      spendLimit: spendLimitArg,
    }),
    async (p) => {
      const refusal = createRefusal(p);
      if (refusal !== undefined) throw new Error(refusal);
      return scrubbed(async () => {
        const root = await send("POST", BUDGET_PATH, createBody(p));
        return jsonResult({ ok: true, budget: writtenBudget(root, (b) => b.name === p.name) });
      });
    },
  );
}

function registerBudgetUpdate({ registerWriteTool, get, send }: BudgetWriteParts): void {
  const updateRefusal = (p: BudgetWriteArgs) => budgetRefusal(p, "update");

  registerWriteTool(
    "kubecost_budget_update",
    {
      mutates: "kubecost.budget.update",
      // The budget is recorded before the write, as this connector shows it (no recipient).
      recoverable: false,
      capturePreState: budgetPreStateRead(get),
      scopeTargetOf: (p) => ({ kind: "budget", value: p.budgetId }),
      refuseBefore: updateRefusal,
    },
    "Change a Kubecost budget by its `budgetId`: its `name`, `values`, `interval` (with `intervalDay`), `intervalDay` or `spendLimit`, shaped as in `kubecost_budget_create`. Give at least one; a field not given is left as it is. The budget is read first (`GET /model/budgets`) and written back whole (`POST /model/budget` with its id), so its alert actions and recipients stay exactly as they are; its type cannot be changed. A budget whose recipients Kubecost returns masked or malformed is refused, since writing them back would break its alerts. Returns `{ ok, budget }`, the budget after the change (`budget` is null if Kubecost's reply could not be read; the change was still made).",
    z.object({
      budgetId: budgetIdArg,
      name: budgetNameArg.optional(),
      values: valuesArg.optional(),
      interval: intervalArg.optional(),
      intervalDay: intervalDayArg.optional(),
      spendLimit: spendLimitArg.optional(),
    }),
    async (p) => {
      const refusal = updateRefusal(p);
      if (refusal !== undefined) throw new Error(refusal);
      const read = await readBudget(get, p.budgetId);
      if (hasMaskedRecipient(read)) {
        throw new Error(
          "Kubecost returned this budget's alert recipients masked or malformed, so writing it back could break its alerts; change it in the Kubecost UI",
        );
      }
      const dayRefusal = intervalDayRefusal(
        p.interval ?? (typeof read["interval"] === "string" ? read["interval"] : null),
        p.intervalDay,
      );
      if (dayRefusal !== undefined) throw new Error(dayRefusal);
      return scrubbed(async () => {
        const root = await send("POST", BUDGET_PATH, updateBody(read, p));
        return jsonResult({ ok: true, budget: writtenBudget(root, (b) => b.id === p.budgetId) });
      });
    },
  );
}

function registerBudgetDelete({ registerWriteTool, get, send }: BudgetWriteParts): void {
  registerWriteTool(
    "kubecost_budget_delete",
    {
      mutates: "kubecost.budget.delete",
      // A deleted budget can be made again, but under a new id, with its actions lost.
      recoverable: false,
      capturePreState: budgetPreStateRead(get),
      scopeTargetOf: (p) => ({ kind: "budget", value: p.budgetId }),
    },
    "Delete a Kubecost budget by its `budgetId` (`DELETE /model/budget?id=`). The budget is read first, so an unknown id is refused rather than reported deleted. Its alert actions go with it. Returns `{ ok, budgetId }`.",
    z.object({ budgetId: budgetIdArg }),
    async (p) => {
      await readBudget(get, p.budgetId);
      return scrubbed(async () => {
        const root = await send(
          "DELETE",
          `${BUDGET_PATH}?id=${encodeURIComponent(p.budgetId)}`,
          undefined,
        );
        throwOnRefusedWrite(root, "delete");
        return jsonResult({ ok: true, budgetId: p.budgetId });
      });
    },
  );
}
