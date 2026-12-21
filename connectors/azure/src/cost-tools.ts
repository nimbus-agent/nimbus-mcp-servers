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
import { type ArmCall, ArmError, armClient } from "./arm.ts";
import { armScope, encodedPath } from "./arm-paths.ts";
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
const groupName = z
  .string()
  .regex(/^[A-Za-z0-9_.:\- ]{1,128}$/, {
    message: "a grouping name is 1-128 letters, digits, spaces or _ . : -",
  });
const cursor = z.string().min(1).max(4096);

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
}
