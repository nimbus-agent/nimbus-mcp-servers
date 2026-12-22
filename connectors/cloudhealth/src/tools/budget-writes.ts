import { z } from "zod";
import { hasControlChar } from "../../../../shared/control-chars.ts";
import { createTurns } from "../../../../shared/in-turn.ts";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import {
  BUDGET,
  BUDGET_FIELDS,
  budgetIdArg,
  budgetPreState,
  type CloudhealthBudget,
  cloudhealthBudget,
  MONTH,
} from "../budget.ts";
import {
  createInput,
  createRefusal,
  showsUpdate,
  updateInput,
  updateRefusal,
} from "../budget-body.ts";
import type { CloudhealthClient } from "../client.ts";
import { gqlLiteral } from "../graphql.ts";
import { readNode } from "../node.ts";
import type { WriteRegistrar } from "./registrars.ts";

const nameArg = z.string().trim().min(1).max(255);
const monthArg = z.string().regex(MONTH, "a month as YYYY-MM");
const groupIdArg = z
  .string()
  .min(1)
  .max(200)
  .refine((id) => !hasControlChar(id), { message: "an id has no control characters" });

const entriesArg = z
  .array(
    z.object({
      month: monthArg,
      // Whole only: the sealed consent request a 2026-07-28 client answers cannot carry a fraction.
      amount: z.number().int("a whole amount").min(1).max(1e12),
      perspectiveId: groupIdArg.optional(),
      perspectiveGroupId: groupIdArg.optional(),
    }),
  )
  .min(1)
  .max(600);

export function registerBudgetWrites({
  registerWriteTool,
  client,
  now,
}: {
  registerWriteTool: WriteRegistrar;
  client: CloudhealthClient;
  now: () => number;
}): void {
  // An update of the amounts sends all it read, so two at once would undo each other's change.
  const inTurn = createTurns();
  const preState = async (p: { budgetId: string }) =>
    budgetPreState(await readNode(client, BUDGET, p.budgetId));

  /** The budget a write answered with, which must be a budget that `shows` the write. */
  const confirmed = (
    raw: unknown,
    shows: (budget: CloudhealthBudget) => boolean = () => true,
  ): CloudhealthBudget => {
    const budget = cloudhealthBudget(raw, now());
    const known = budget !== null && budgetIdArg.safeParse(budget.id).success;
    if (!known || !shows(budget)) {
      throw new Error(
        "CloudHealth's reply did not confirm the budget; the change was sent, read it back before retrying",
      );
    }
    return budget;
  };

  registerWriteTool(
    "cloudhealth_budget_create",
    {
      mutates: "cloudhealth.budget.create",
      // A delete of the new budget undoes it.
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "cloud", value: p.cloud }),
      refuseBefore: createRefusal,
    },
    'Create a CloudHealth budget (GraphQL `createBudget`): monthly amounts for one `cloud` (`AWS`, `AZURE` or `GCP`) over one fiscal year, the 12 months from `fiscalStart` (`YYYY-MM`). `entries` holds `{ month: "YYYY-MM", amount }`, whole amounts in the currency CloudHealth reports in, for all 12 months: CloudHealth may fill in missing months itself, so they are refused. To split the budget by a perspective, give every entry the same `perspectiveId` and a `perspectiveGroupId` (ids from `cloudhealth_perspective_list` and `cloudhealth_perspective_get`), with all 12 months for each group; at most 600 entries. `useAmortization` budgets amortized cost and `useRollover` carries unspent amounts over; both default to false. The cloud, the year and the split cannot be changed later. Each call makes a new budget, so do not repeat one that may have worked: look in `cloudhealth_budget_list` first. Returns `{ ok, budget }`, shaped as in `cloudhealth_budget_get`.',
    z.object({
      name: nameArg,
      cloud: z.enum(["AWS", "AZURE", "GCP"]),
      fiscalStart: monthArg,
      entries: entriesArg,
      useAmortization: z.boolean().optional(),
      useRollover: z.boolean().optional(),
    }),
    async (p) => {
      const refusal = createRefusal(p);
      if (refusal !== undefined) throw new Error(refusal);
      const data = await client.mutate(
        `mutation { createBudget(input: ${gqlLiteral(createInput(p))}) { id ${BUDGET_FIELDS} } }`,
      );
      return jsonResult({ ok: true, budget: confirmed(data["createBudget"]) });
    },
  );

  registerWriteTool(
    "cloudhealth_budget_update",
    {
      mutates: "cloudhealth.budget.update",
      // The budget is recorded before the write, as CloudHealth wrote it.
      recoverable: false,
      capturePreState: preState,
      scopeTargetOf: (p) => ({ kind: "budget", value: p.budgetId }),
      refuseBefore: updateRefusal,
    },
    "Change a CloudHealth budget by its `budgetId` (GraphQL `updateBudget`): its `name`, `useAmortization`, `useRollover`, or `entries` shaped as in `cloudhealth_budget_create`; give at least one. The budget is read first. With `entries`, every stored entry is sent back with the given ones laid over: one for a stored month and group replaces its amount, a new group is added when it is given all 12 months, and the rest stay as they are. Entries must be in the budget's year and split as the budget is; an entry cannot be removed here. CloudHealth offers no version check: a change someone else makes between the read and the write can be overwritten. Returns `{ ok, budget }`, shaped as in `cloudhealth_budget_get`.",
    z.object({
      budgetId: budgetIdArg,
      name: nameArg.optional(),
      useAmortization: z.boolean().optional(),
      useRollover: z.boolean().optional(),
      entries: entriesArg.optional(),
    }),
    async (p) => {
      const refusal = updateRefusal(p);
      if (refusal !== undefined) throw new Error(refusal);
      const budget = await inTurn(p.budgetId, async () => {
        const raw = await readNode(client, BUDGET, p.budgetId);
        const data = await client.mutate(
          `mutation Update($id: ID!) { updateBudget(id: $id, input: ${gqlLiteral(updateInput(raw, p))}) { id ${BUDGET_FIELDS} } }`,
          { id: p.budgetId },
        );
        return confirmed(
          data["updateBudget"],
          (after) => after.id === p.budgetId && showsUpdate(after, p),
        );
      });
      return jsonResult({ ok: true, budget });
    },
  );

  registerWriteTool(
    "cloudhealth_budget_delete",
    {
      mutates: "cloudhealth.budget.delete",
      // CloudHealth offers no way to restore a deleted budget; it can only be made again, under a new id.
      recoverable: false,
      capturePreState: preState,
      scopeTargetOf: (p) => ({ kind: "budget", value: p.budgetId }),
    },
    "Delete a CloudHealth budget by its `budgetId` (GraphQL `delete`); CloudHealth cannot restore it. Only a budget's id is taken, and the budget is read first, so an unknown id is refused rather than reported deleted. Returns `{ ok, budgetId }`.",
    z.object({ budgetId: budgetIdArg }),
    async (p) => {
      // CloudHealth deletes any kind of object through this one mutation: be sure this is a budget.
      await readNode(client, BUDGET, p.budgetId);
      const data = await client.mutate("mutation Delete($id: ID!) { delete(id: $id) }", {
        id: p.budgetId,
      });
      if (data["delete"] !== true) {
        throw new Error(
          "CloudHealth's reply did not confirm the delete; it was sent, look for the budget before retrying",
        );
      }
      return jsonResult({ ok: true, budgetId: p.budgetId });
    },
  );
}
