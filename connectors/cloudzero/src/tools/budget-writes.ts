/** The three CloudZero budget writes: create, update and delete. */

import { z } from "zod";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import { asRecord } from "../../../../shared/search-filter.ts";
import {
  budgetCreateBody,
  budgetPreState,
  budgetRefusal,
  budgetUpdateBody,
  budgetUpdateRefusal,
  cloudzeroBudget,
} from "../budget.ts";
import { type CloudzeroClient, idArg, orNotFound, required, withTestMode } from "../client.ts";
import type { WriteRegistrar } from "./registrars.ts";
import { TEST_MODE_NOTE } from "./test-mode.ts";
import { idempotency, unconfirmed } from "./writes.ts";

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

interface BudgetWriteParts {
  readonly registerWriteTool: WriteRegistrar;
  readonly testable: CloudzeroClient;
  readonly now: () => number;
}

export function registerBudgetWrites(parts: BudgetWriteParts): void {
  registerBudgetCreate(parts);
  registerBudgetUpdate(parts);
  registerBudgetDelete(parts);
}

/** The raw budget with `id`, or "no CloudZero budget <id>". */
async function readRawBudget(testable: CloudzeroClient, id: string): Promise<unknown> {
  const root = await orNotFound(
    () => testable.get(`/v2/budgets/${encodeURIComponent(id)}`),
    `no CloudZero budget ${id}`,
  );
  return required(root, "budget", "/v2/budgets/{budgetId}");
}

function budgetPreStateRead(testable: CloudzeroClient) {
  return async (p: { budgetId: string }) =>
    budgetPreState(await readRawBudget(testable, p.budgetId));
}

/** The budget a write's reply carries, or null when it cannot be read. */
function writtenBudget(root: unknown, nowMs: number) {
  return cloudzeroBudget(asRecord(root)?.["budget"], nowMs);
}

function registerBudgetCreate({ registerWriteTool, testable, now }: BudgetWriteParts): void {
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
      return jsonResult(withTestMode({ ok: true, budget: writtenBudget(root, now()) }));
    },
  );
}

function registerBudgetUpdate({ registerWriteTool, testable, now }: BudgetWriteParts): void {
  registerWriteTool(
    "cloudzero_budget_update",
    {
      mutates: "cloudzero.budget.update",
      // The budget is recorded before the write, as CloudZero wrote it.
      recoverable: false,
      capturePreState: budgetPreStateRead(testable),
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
      const read = await readRawBudget(testable, p.budgetId);
      const root = await testable.send(
        "PATCH",
        `/v2/budgets/${encodeURIComponent(p.budgetId)}`,
        budgetUpdateBody(read, p),
        idempotency(),
      );
      return jsonResult(withTestMode({ ok: true, budget: writtenBudget(root, now()) }));
    },
  );
}

function registerBudgetDelete({ registerWriteTool, testable }: BudgetWriteParts): void {
  registerWriteTool(
    "cloudzero_budget_delete",
    {
      mutates: "cloudzero.budget.delete",
      // CloudZero offers no way to restore a deleted budget; it can only be made again, under a
      // new id.
      recoverable: false,
      capturePreState: budgetPreStateRead(testable),
      scopeTargetOf: (p) => ({ kind: "budget", value: p.budgetId }),
    },
    `Delete a CloudZero budget by its \`budgetId\` (\`DELETE /v2/budgets/{budgetId}\`); CloudZero cannot restore it. The budget is read first, so an unknown id is refused rather than reported deleted. Needs the key scopes \`budgets:read_budget\` and \`budgets:delete_budget\`. Returns \`{ ok, budgetId }\`.${TEST_MODE_NOTE}`,
    z.object({ budgetId: idArg }),
    async (p) => {
      await readRawBudget(testable, p.budgetId);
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
