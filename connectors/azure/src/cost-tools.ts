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
import { type ArmCall, ArmError, armClient } from "./arm.ts";
import {
  armScope,
  budgetName,
  encodedPath,
  parseRecommendationArmId,
  recommendationArmId,
  subscriptionId,
} from "./arm-paths.ts";
import { BUDGET_API_VERSION, budgetPage, toBudget } from "./budgets.ts";
import {
  QUERY_API_VERSION,
  QUERY_GRANULARITIES,
  QUERY_TYPES,
  queryBody,
  queryRows,
} from "./cost-query.ts";

const DAY_MS = 86_400_000;
const QUERY_TIMEOUT_MS = 120_000;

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

export function registerAzureCostTools(
  reg: ReturnType<typeof createZodToolRegistrar>,
  _registerWriteTool: WriteToolRegistrar,
  deps: AzureCostToolDeps = { arm: armClient(), now: Date.now },
): void {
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
        to: cliDay(window.endMs),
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
}
