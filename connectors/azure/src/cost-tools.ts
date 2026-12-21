/**
 * The azure connector's cost tools: Cost Management spend, budgets and Advisor cost
 * recommendations, in the cost kit's shapes. Registered by `registerAzureTools` with its own two
 * registrars, so every write here goes through the same consent gate as the connector's other
 * writes. Design: docs/superpowers/specs/2026-12-20-cost-connectors-design.md (step 2); plan:
 * docs/superpowers/plans/2026-12-21-cost-step-2-azure.md.
 *
 * These tools call the ARM REST API over HTTPS (`arm.ts`), not the az CLI.
 */
import { z } from "zod";
import type { WriteToolRegistrar } from "../../../shared/consent-kit.ts";
import { cliDay, costWindow, MAX_EPOCH_MS } from "../../../shared/cost-kit.ts";
import type { createZodToolRegistrar } from "../../../shared/mcp-tool-kit.ts";
import { mcpJsonResult as jsonResult } from "../../../shared/mcp-tool-kit.ts";
import { ADVISOR_API_VERSION, recommendationPage, toRecommendation } from "./advisor.ts";
import { type ArmCall, ArmError, armClient, skipTokenOf } from "./arm.ts";
import {
  actionGroupId,
  armScope,
  budgetName,
  encodedPath,
  firstOfMonth,
  isoDay,
  isSafeArmSegment,
  parseRecommendationArmId,
  recommendationArmId,
  subscriptionId,
} from "./arm-paths.ts";
import {
  BUDGET_API_VERSION,
  type BudgetChange,
  budgetPage,
  budgetRefusal,
  createBudgetBody,
  toBudget,
  updatedBudgetBody,
} from "./budgets.ts";
import {
  QUERY_API_VERSION,
  QUERY_GRANULARITIES,
  QUERY_TYPES,
  queryBody,
  queryRows,
} from "./cost-query.ts";

const DAY_MS = 86_400_000;
const QUERY_TIMEOUT_MS = 120_000;
/** The most pages of a subscription's suppressions a reactivate reads. */
const SUPPRESSION_PAGES = 10;

const QUOTA =
  "Each call is one Cost Management query, which counts against the tenant's quota (12 per 10 seconds, 600 per hour); the tool never pages on its own: pass nextCursor back for the next page.";

export interface AzureCostToolDeps {
  readonly arm: ArmCall;
  readonly now: () => number;
}

const epochMs = z.number().int().nonnegative().max(MAX_EPOCH_MS);
/** A grouping name: a dimension (ServiceName, ResourceGroupName, ...) or a tag key. */
const groupName = z.string().regex(/^[A-Za-z0-9_.:\- ]{1,128}$/, {
  message: "a grouping name is 1-128 letters, digits, spaces or _ . : -",
});
const cursor = z.string().min(1).max(4096);
const TIME_GRAINS = ["Monthly", "Quarterly", "Annually"] as const;
const budgetAmount = z.number().positive().max(1e12);
const budgetAlert = z.object({
  threshold: z.number().min(0).max(1000),
  thresholdType: z.enum(["Actual", "Forecasted"]).optional(),
  operator: z.enum(["GreaterThan", "GreaterThanOrEqualTo"]).optional(),
  contactEmails: z.array(z.email().max(254)).max(50).optional(),
  contactGroups: z.array(actionGroupId).max(5).optional(),
});

/** A 404 as "not found" in the caller's words; anything else as {@link armFailure} reads it. */
export async function armOrNotFound<T>(fn: () => Promise<T>, notFound: string): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof ArmError && e.status === 404) throw new Error(notFound);
    return armFailure(e);
  }
}

/** An ArmError as the caller should read it; any other error is passed on as it is. */
export function armFailure(e: unknown): never {
  if (e instanceof ArmError && e.status === 429) {
    const wait =
      e.retryAfterSeconds === null
        ? "try again later"
        : `try again in ${String(e.retryAfterSeconds)} seconds`;
    throw new Error(`Azure is throttling these requests (429): ${wait}`);
  }
  throw e;
}

export async function armOrExplain<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    return armFailure(e);
  }
}

/**
 * The registrars come in one object, as `aws` passes them: the gateway's write scan follows a
 * registrar passed that way, and not one passed as a positional argument.
 */
export function registerAzureCostTools(
  registrars: {
    readonly reg: ReturnType<typeof createZodToolRegistrar>;
    readonly registerWriteTool: WriteToolRegistrar;
  },
  deps: AzureCostToolDeps = { arm: armClient(), now: Date.now },
): void {
  const { reg, registerWriteTool } = registrars;
  const { arm } = deps;

  reg(
    "azure_cost_list",
    `Azure spend from Cost Management (the query API) as cost rows: {items: [{date, amount, currency, groups: [{name, value}]}], nextCursor, skipped}. ${QUOTA} scope: an ARM scope (/subscriptions/{id}, a resource group, a billing account or a management group). Window: sinceMs/untilMs (default the last 30 days, at most 365), days in UTC, the last one included. type: ActualCost (default) or AmortizedCost. granularity: Daily (default) or Monthly (dated the month's first day). groupBy: up to 2 of {type: Dimension|TagKey, name}; a group is named by the dimension, or 'tag:<key>' with an untagged value null. A row whose cost is not a number is skipped and counted; a missing currency is null.`,
    z.object({
      scope: armScope,
      sinceMs: epochMs.optional(),
      untilMs: epochMs.optional(),
      type: z.enum(QUERY_TYPES).optional(),
      granularity: z.enum(QUERY_GRANULARITIES).optional(),
      groupBy: z
        .array(z.object({ type: z.enum(["Dimension", "TagKey"]), name: groupName }))
        .max(2, { message: "groupBy takes at most 2 groupings" })
        .optional(),
      cursor: cursor.optional(),
    }),
    async (p) => {
      const window = costWindow(p.sinceMs, p.untilMs, deps.now(), {
        defaultDays: 30,
        maxDays: 365,
      });
      const groupBy = p.groupBy ?? [];
      const body = queryBody({
        type: p.type ?? "ActualCost",
        granularity: p.granularity ?? "Daily",
        from: cliDay(window.startMs ?? window.endMs - 30 * DAY_MS),
        // Cost Management's `to` is inclusive: the day before the kit's exclusive end day, so a
        // midnight untilMs excludes its day here as it does in every other cost tool.
        to: cliDay(Math.ceil(window.endMs / DAY_MS) * DAY_MS - DAY_MS),
        groupBy,
      });
      const query: Record<string, string> = { "api-version": QUERY_API_VERSION };
      if (p.cursor !== undefined) query["$skiptoken"] = p.cursor;
      const reply = await armOrExplain(() =>
        arm(
          "POST",
          encodedPath(p.scope, "providers", "Microsoft.CostManagement", "query"),
          query,
          body,
          {
            timeoutMs: QUERY_TIMEOUT_MS,
          },
        ),
      );
      return jsonResult(queryRows(reply.body, groupBy));
    },
  );

  const budgetPath = (scope: string, ...rest: string[]) =>
    encodedPath(scope, "providers", "Microsoft.Consumption", "budgets", ...rest);

  reg(
    "azure_budget_list",
    "The budgets at an ARM scope (a subscription, resource group, billing account or management group), each {name, type, period, limit, unit, currency, actualSpend, forecastedSpend, startDate, endDate}, as {items, nextCursor, skipped}. A value that cannot be read is null, never guessed. Pass nextCursor back for the next page.",
    z.object({ scope: armScope, cursor: cursor.optional() }),
    async (p) => {
      const query: Record<string, string> = { "api-version": BUDGET_API_VERSION };
      if (p.cursor !== undefined) query["$skiptoken"] = p.cursor;
      const reply = await armOrExplain(() => arm("GET", budgetPath(p.scope), query));
      return jsonResult(budgetPage(reply.body));
    },
  );

  reg(
    "azure_budget_get",
    "One budget at an ARM scope, by name: {name, type, period, limit, unit, currency, actualSpend, forecastedSpend, startDate, endDate}. The before-state of azure_budget_update and azure_budget_delete.",
    z.object({ scope: armScope, name: budgetName }),
    async (p) => {
      const reply = await armOrNotFound(
        () => arm("GET", budgetPath(p.scope, p.name), { "api-version": BUDGET_API_VERSION }),
        `no budget ${p.name} in ${p.scope}`,
      );
      const budget = toBudget(reply.body);
      if (budget === null) throw new Error(`Azure returned no readable budget for ${p.name}`);
      return jsonResult(budget);
    },
  );

  const recommendationPath = (id: string, ...rest: string[]) => {
    const parts = parseRecommendationArmId(id);
    return encodedPath(
      parts.resourceUri,
      "providers",
      "Microsoft.Advisor",
      "recommendations",
      parts.recommendationName,
      ...rest,
    );
  };

  reg(
    "azure_advisor_cost_recommendation_list",
    "Azure Advisor's cost recommendations for a subscription, each {id (the recommendation's ARM id), provider, accountId, service, resource, description, type, category, saving: {amount, period: month, currency}, createdAt, documentationUrl, status (New, Postponed, Dismissed, Completed)}, as {items, nextCursor, skipped}. top: 1-100 per page (default 50). A saving that cannot be read is null. Pass nextCursor back for the next page.",
    z.object({
      subscriptionId,
      top: z.number().int().min(1).max(100).optional(),
      cursor: cursor.optional(),
    }),
    async (p) => {
      const query: Record<string, string> = {
        "api-version": ADVISOR_API_VERSION,
        $filter: "Category eq 'Cost'",
        $top: String(p.top ?? 50),
      };
      if (p.cursor !== undefined) query["$skipToken"] = p.cursor;
      const reply = await armOrExplain(() =>
        arm(
          "GET",
          encodedPath(
            `/subscriptions/${p.subscriptionId}`,
            "providers",
            "Microsoft.Advisor",
            "recommendations",
          ),
          query,
        ),
      );
      return jsonResult(recommendationPage(reply.body));
    },
  );

  reg(
    "azure_advisor_recommendation_get",
    "One Azure Advisor recommendation by its ARM id (as azure_advisor_cost_recommendation_list returns it), in the same shape. The before-state of the postpone, dismiss and reactivate writes.",
    z.object({ id: recommendationArmId }),
    async (p) => {
      const reply = await armOrNotFound(
        () => arm("GET", recommendationPath(p.id), { "api-version": ADVISOR_API_VERSION }),
        `no Advisor recommendation ${p.id}`,
      );
      const rec = toRecommendation(reply.body);
      if (rec === null) throw new Error("Azure returned no readable recommendation");
      return jsonResult(rec);
    },
  );

  /** The budget's raw ARM record, or "not found" in the caller's words. */
  async function readBudget(scope: string, name: string): Promise<Record<string, unknown>> {
    const reply = await armOrNotFound(
      () => arm("GET", budgetPath(scope, name), { "api-version": BUDGET_API_VERSION }),
      `no budget ${name} in ${scope}`,
    );
    const body = reply.body;
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      throw new Error(`Azure returned no readable budget for ${name}`);
    }
    return body as Record<string, unknown>;
  }

  /** A budget is named within its scope: one service principal reaches many subscriptions. */
  const budgetScope = (p: { scope: string; name: string }) => ({
    kind: "budget",
    value: `${p.scope}/${p.name}`,
  });
  const refuse = (c: BudgetChange, kind: "create" | "update"): void => {
    const why = budgetRefusal(c, kind);
    if (why !== undefined) throw new Error(why);
  };

  registerWriteTool(
    "azure_budget_create",
    {
      mutates: "azure.budget.create",
      recoverable: true,
      scopeTargetOf: budgetScope,
      refuseBefore: (p) => budgetRefusal(p, "create"),
    },
    "Create an Azure Cost budget at an ARM scope: a limit of amount (in the billing currency) per timeGrain (Monthly, Quarterly or Annually; default Monthly) from startDate (the first of a month, YYYY-MM-01) to endDate (default ten years on), with 1-5 alerts, each a percentage threshold (0-1000) of Actual or Forecasted spend sent to up to 50 emails or up to 5 action groups (action groups only at a subscription or resource group scope). A name already taken at that scope is refused (use azure_budget_update). Returns {ok, scope, name}. Undone by azure_budget_delete.",
    z.object({
      scope: armScope,
      name: budgetName,
      amount: budgetAmount,
      timeGrain: z.enum(TIME_GRAINS).default("Monthly"),
      startDate: firstOfMonth,
      endDate: isoDay.optional(),
      alerts: z.array(budgetAlert).min(1).max(5),
    }),
    async (p) => {
      refuse(p, "create");
      // A PUT to a taken name would replace that budget, so a create looks first.
      try {
        await arm("GET", budgetPath(p.scope, p.name), { "api-version": BUDGET_API_VERSION });
        throw new Error(
          `a budget named ${p.name} already exists in ${p.scope}; use azure_budget_update`,
        );
      } catch (e) {
        if (!(e instanceof ArmError && e.status === 404)) armFailure(e);
      }
      await armOrExplain(() =>
        arm(
          "PUT",
          budgetPath(p.scope, p.name),
          { "api-version": BUDGET_API_VERSION },
          createBudgetBody(p),
        ),
      );
      return jsonResult({ ok: true, scope: p.scope, name: p.name });
    },
  );

  registerWriteTool(
    "azure_budget_update",
    {
      mutates: "azure.budget.update",
      recoverable: true,
      capturePreState: async (p) => readBudget(p.scope, p.name),
      scopeTargetOf: budgetScope,
      refuseBefore: (p) => budgetRefusal(p, "update"),
    },
    "Change an Azure budget's amount, timeGrain, endDate or alerts (the alerts given replace all of its alerts). The budget is read, the change merged into what it has, and written back with the eTag read, so a budget changed by someone else in between is refused, not overwritten. Returns {ok, scope, name}.",
    z.object({
      scope: armScope,
      name: budgetName,
      amount: budgetAmount.optional(),
      timeGrain: z.enum(TIME_GRAINS).optional(),
      endDate: isoDay.optional(),
      alerts: z.array(budgetAlert).min(1).max(5).optional(),
    }),
    async (p) => {
      refuse(p, "update");
      const current = await readBudget(p.scope, p.name);
      try {
        await arm(
          "PUT",
          budgetPath(p.scope, p.name),
          { "api-version": BUDGET_API_VERSION },
          updatedBudgetBody(current, p),
        );
      } catch (e) {
        if (e instanceof ArmError && e.status === 412) {
          throw new Error(`the budget ${p.name} changed since it was read; read it again`);
        }
        armFailure(e);
      }
      return jsonResult({ ok: true, scope: p.scope, name: p.name });
    },
  );

  registerWriteTool(
    "azure_budget_delete",
    {
      mutates: "azure.budget.delete",
      // Deleting a budget deletes its alerts too; the budget is recorded first so it can be made
      // again, but its alert history cannot.
      recoverable: false,
      capturePreState: async (p) => readBudget(p.scope, p.name),
      scopeTargetOf: budgetScope,
    },
    "Delete an Azure budget, with its alerts. Returns {ok, scope, name}.",
    z.object({ scope: armScope, name: budgetName }),
    async (p) => {
      await armOrNotFound(
        () => arm("DELETE", budgetPath(p.scope, p.name), { "api-version": BUDGET_API_VERSION }),
        `no budget ${p.name} in ${p.scope}`,
      );
      return jsonResult({ ok: true, scope: p.scope, name: p.name });
    },
  );

  /** The recommendation's raw ARM record: the before-state every Advisor write records. */
  async function readRecommendation(id: string): Promise<Record<string, unknown>> {
    const reply = await armOrNotFound(
      () => arm("GET", recommendationPath(id), { "api-version": ADVISOR_API_VERSION }),
      `no Advisor recommendation ${id}`,
    );
    const body = reply.body;
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      throw new Error("Azure returned no readable recommendation");
    }
    return body as Record<string, unknown>;
  }

  const recommendationScope = (p: { id: string }) => ({
    kind: "advisor-recommendation",
    value: p.id,
  });
  const advisorWrite = (mutates: string) => ({
    mutates,
    // A postpone or dismissal is a suppression, which azure_advisor_recommendation_reactivate removes.
    recoverable: true,
    capturePreState: async (p: { id: string }) => readRecommendation(p.id),
    scopeTargetOf: recommendationScope,
  });

  /** PUT one new suppression on the recommendation; `ttl` absent dismisses it until reactivated. */
  async function suppress(id: string, ttl: string | undefined): Promise<string> {
    const name = crypto.randomUUID();
    await armOrNotFound(
      () =>
        arm(
          "PUT",
          recommendationPath(id, "suppressions", name),
          { "api-version": ADVISOR_API_VERSION },
          { properties: ttl === undefined ? {} : { ttl } },
        ),
      `no Advisor recommendation ${id}`,
    );
    return name;
  }

  registerWriteTool(
    "azure_advisor_recommendation_postpone",
    advisorWrite("azure.advisor.recommendation.postpone"),
    "Postpone an Azure Advisor recommendation (by its ARM id) for 1-90 days: Advisor hides it until then. Returns {ok, id, suppression, postponedDays}. Undone by azure_advisor_recommendation_reactivate.",
    z.object({ id: recommendationArmId, days: z.number().int().min(1).max(90) }),
    async (p) => {
      const suppression = await suppress(p.id, `${String(p.days).padStart(2, "0")}:00:00:00`);
      return jsonResult({ ok: true, id: p.id, suppression, postponedDays: p.days });
    },
  );

  registerWriteTool(
    "azure_advisor_recommendation_dismiss",
    advisorWrite("azure.advisor.recommendation.dismiss"),
    "Dismiss an Azure Advisor recommendation (by its ARM id) until it is reactivated. Returns {ok, id, suppression}. Undone by azure_advisor_recommendation_reactivate.",
    z.object({ id: recommendationArmId }),
    async (p) => {
      const suppression = await suppress(p.id, undefined);
      return jsonResult({ ok: true, id: p.id, suppression });
    },
  );

  registerWriteTool(
    "azure_advisor_recommendation_reactivate",
    advisorWrite("azure.advisor.recommendation.reactivate"),
    `Reactivate a postponed or dismissed Azure Advisor recommendation (by its ARM id): every suppression the subscription lists for it is deleted. Reads at most ${String(SUPPRESSION_PAGES)} pages of the subscription's suppressions. Returns {ok, id, reactivated, failed: [{suppression, error}]}: ok is false when any delete failed, with partial: true when others succeeded; a delete that fails is listed after the others are tried.`,
    z.object({ id: recommendationArmId }),
    async (p) => {
      const { subscriptionId: sub } = parseRecommendationArmId(p.id);
      const prefix = `${p.id}/suppressions/`.toLowerCase();
      // A Set: a suppression on two pages (the list shifted between them) is deleted once.
      const names = new Set<string>();
      const seen = new Set<string>();
      let token: string | null = null;
      let truncated = false;
      for (let page = 0; ; page += 1) {
        if (page === SUPPRESSION_PAGES) {
          truncated = true;
          break;
        }
        const query: Record<string, string> = { "api-version": ADVISOR_API_VERSION };
        if (token !== null) query["$skipToken"] = token;
        const reply = await armOrExplain(() =>
          arm(
            "GET",
            encodedPath(`/subscriptions/${sub}`, "providers", "Microsoft.Advisor", "suppressions"),
            query,
          ),
        );
        const body = reply.body as { value?: unknown; nextLink?: unknown } | null;
        for (const item of Array.isArray(body?.value) ? body.value : []) {
          const id = (item as { id?: unknown } | null)?.id;
          if (typeof id !== "string" || !id.toLowerCase().startsWith(prefix)) continue;
          const name = id.slice(prefix.length);
          if (isSafeArmSegment(name)) names.add(name);
        }
        token = skipTokenOf(body?.nextLink);
        if (token === null || seen.has(token)) break;
        seen.add(token);
      }
      const failed: Array<{ suppression: string; error: string }> = [];
      let reactivated = 0;
      for (const name of names) {
        try {
          await arm("DELETE", recommendationPath(p.id, "suppressions", name), {
            "api-version": ADVISOR_API_VERSION,
          });
          reactivated += 1;
        } catch (e) {
          failed.push({ suppression: name, error: e instanceof Error ? e.message : String(e) });
        }
      }
      if (names.size === 0) {
        return jsonResult({
          ok: true,
          id: p.id,
          reactivated: 0,
          failed: [],
          message: truncated
            ? `the suppression list was not read to its end (${String(SUPPRESSION_PAGES)} pages); no postpone or dismissal found in what was read`
            : "no postpone or dismissal found for this recommendation",
        });
      }
      return jsonResult({
        // ok only when every delete succeeded; partial when some did and some did not.
        ok: failed.length === 0,
        id: p.id,
        reactivated,
        failed,
        ...(reactivated > 0 && failed.length > 0 ? { partial: true } : {}),
        ...(truncated ? { truncated } : {}),
      });
    },
  );
}
