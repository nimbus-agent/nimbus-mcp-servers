/** The three Vantage budget writes: create, update and delete. */

import { z } from "zod";
import { utcDay } from "../../../../shared/cost-kit.ts";
import { optionalEnv } from "../../../../shared/env-json-api.ts";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import { asRecord } from "../../../../shared/search-filter.ts";
import { orMayHaveApplied } from "../../../../shared/send-change.ts";
import {
  type BudgetWriteArgs,
  budgetBody,
  budgetRefusal,
  MAX_PERIODS,
  vantageBudget,
} from "../budget.ts";
import { tokenArg } from "./args.ts";
import type { WriteRegistrar } from "./registrars.ts";
import { type VantageGet, type VantageSend, vantageStatus } from "./rest.ts";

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

interface BudgetWriteParts {
  readonly registerWriteTool: WriteRegistrar;
  readonly get: VantageGet;
  readonly send: VantageSend;
  /** Today's UTC day, which a budget's current period is judged against. */
  readonly today: () => string;
}

export function registerBudgetWrites(parts: BudgetWriteParts): void {
  registerBudgetCreate(parts);
  registerBudgetUpdate(parts);
  registerBudgetDelete(parts);
}

/**
 * One write. A 403 names the Write scope (a read-only token is the usual cause); a 404 names the
 * budget when `missing` is given. Nothing is retried: Vantage has no idempotency key.
 */
async function write(
  send: VantageSend,
  method: "POST" | "PUT" | "DELETE",
  path: string,
  body: unknown,
  missing?: string,
): Promise<unknown> {
  try {
    return await orMayHaveApplied(`Vantage ${method} ${path}`, () => send(method, path, body));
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
}

const budgetPath = (token: string): string => `/budgets/${encodeURIComponent(token)}`;

/** The budget as Vantage holds it, for the audit's pre-state: no performance series. */
function budgetPreStateRead(get: VantageGet) {
  return async (p: { budgetToken: string }): Promise<Record<string, unknown>> =>
    asRecord(await get(budgetPath(p.budgetToken))) ?? {};
}

/** The create's workspace: the argument, else VANTAGE_WORKSPACE_TOKEN, else "". */
const createWorkspace = (p: { workspaceToken?: string | undefined }): string =>
  p.workspaceToken ?? optionalEnv("VANTAGE_WORKSPACE_TOKEN", "");

function registerBudgetCreate({ registerWriteTool, send, today }: BudgetWriteParts): void {
  const createRefusal = (p: BudgetWriteArgs & { workspaceToken?: string | undefined }) =>
    budgetRefusal(p, "create", createWorkspace(p));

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
      const raw = await write(send, "POST", "/budgets", budgetBody(p, createWorkspace(p)));
      return jsonResult({ ok: true, budget: vantageBudget(raw, today()) });
    },
  );
}

function registerBudgetUpdate({ registerWriteTool, get, send, today }: BudgetWriteParts): void {
  const updateRefusal = (p: BudgetWriteArgs) => budgetRefusal(p, "update");

  registerWriteTool(
    "vantage_budget_update",
    {
      mutates: "vantage.budget.update",
      // Whether `periods` replaces Vantage's list or merges into it is UNVERIFIED, so the old
      // budget is recorded before the write and the update is not claimed undoable.
      recoverable: false,
      capturePreState: budgetPreStateRead(get),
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
        send,
        "PUT",
        budgetPath(p.budgetToken),
        budgetBody(p),
        `no Vantage budget ${p.budgetToken}`,
      );
      return jsonResult({ ok: true, budget: vantageBudget(raw, today()) });
    },
  );
}

function registerBudgetDelete({ registerWriteTool, get, send }: BudgetWriteParts): void {
  registerWriteTool(
    "vantage_budget_delete",
    {
      mutates: "vantage.budget.delete",
      recoverable: false,
      capturePreState: budgetPreStateRead(get),
      scopeTargetOf: (p) => ({ kind: "budget", value: p.budgetToken }),
    },
    "Delete a Vantage budget (`DELETE /budgets/{budgetToken}`). It cannot be undone here; the budget as it was is recorded before the delete. Needs a Vantage API token with the Write scope. Returns `{ ok, budgetToken }`.",
    z.object({ budgetToken: tokenArg }),
    async (p) => {
      await write(
        send,
        "DELETE",
        budgetPath(p.budgetToken),
        undefined,
        `no Vantage budget ${p.budgetToken}`,
      );
      return jsonResult({ ok: true, budgetToken: p.budgetToken });
    },
  );
}
