/** The write budget of one session, as the write registrar spends it. */

import type { McpListResult } from "@nimbus-dev/sdk/connector-kit";

import { createWriteBudget, parseWriteBudget, WRITE_BUDGET_ENV } from "../write-budget.ts";
import { type ConsentContext, refused } from "./record.ts";
import type { ToolHandle } from "./server.ts";

/** The writes one registrar may still run, and the tools it takes out of the list at none. */
export function createSessionBudget(record: ConsentContext["record"]) {
  const handles: ToolHandle[] = [];
  // Throws on a value that is not plain digits, an empty one included, as the scope parse does on a
  // malformed term: read with `Number()`, `abc` became NaN, which `remaining <= 0` never refused.
  const budget = createWriteBudget(parseWriteBudget(process.env[WRITE_BUDGET_ENV]));

  return {
    hasLeft(): boolean {
      return budget.hasLeft();
    },

    /**
     * Take one unit of budget if any is left. Spending the last unit takes every write tool out of
     * `tools/list`.
     *
     * Nothing may be awaited between the check and the decrement, which is why both are the one
     * synchronous call `budget.take()`. Calls run concurrently, and with an await between the two
     * every call in flight passed the check before any of them spent: three approved calls all
     * mutated under a budget of one.
     */
    spendOne(): boolean {
      if (!budget.take()) return false;
      if (!budget.hasLeft()) {
        for (const h of handles) h.disable();
      }
      return true;
    },

    /**
     * The refusal for a spent budget, worded the same for the client at both places it is checked.
     * The audit reason tells them apart: `budget exhausted after approval` follows an `accepted`
     * entry, because the budget ran out while that write's prompt was open.
     */
    async exhausted(
      tool: string,
      target: { kind: string; value: string },
      reason: "budget exhausted" | "budget exhausted after approval",
    ): Promise<McpListResult> {
      await record(tool, "refused", { reason, target });
      return refused("write budget exhausted for this session");
    },

    /** Collected so budget exhaustion can take every write tool out of the list at once. */
    listWhileLeft(handle: ToolHandle): void {
      handles.push(handle);
      // A budget that starts at zero never spends its last unit, so nothing would unlist the tool.
      if (!budget.hasLeft()) handle.disable();
    },
  };
}

export type SessionBudget = ReturnType<typeof createSessionBudget>;
