/**
 * The ordered steps of a standalone write, from the refusals no consent can lift to the approved
 * mutation.
 */

import type { McpListResult } from "@nimbus-dev/sdk/connector-kit";
import {
  inputRequired,
  type McpInputRequired,
  type McpToolContext,
} from "@nimbus-dev/sdk/mcp-server";
import { messageOf } from "../error-text.ts";
import { scopeAllows } from "../write-scope.ts";
import type { AnsweredPrompt, OpenPrompts } from "./open-prompts.ts";
import { clientCanPrompt, consentQuestion, isConsent } from "./question.ts";
import { type ConsentContext, refused } from "./record.ts";
import { runApprovedWrite } from "./run-write.ts";
import type { SessionBudget } from "./session-budget.ts";
import type { Target, TargetTurns } from "./target-turns.ts";
import type { WriteToolConfig } from "./write-config.ts";

/** One write tool in standalone mode: its declaration and its registrar's shared state. */
export type StandaloneWrite<T> = {
  readonly name: string;
  readonly toolCfg: WriteToolConfig<T>;
  readonly handler: (args: T) => Promise<McpListResult>;
  readonly scopeEnv: string;
  readonly context: ConsentContext;
  readonly budget: SessionBudget;
  readonly prompts: OpenPrompts;
  readonly inTurn: TargetTurns;
};

function summaryJson(summary: Record<string, unknown> | undefined): string | undefined {
  return summary === undefined ? undefined : JSON.stringify(summary);
}

/** The two calls of a write: `ask` for consent, and `perform` with the answer. */
export function createConsentSteps<T>(write: StandaloneWrite<T>) {
  const { name, toolCfg, handler, scopeEnv, context, budget, prompts, inTurn } = write;
  const { scope, record } = context;

  /**
   * The scope and `refuseBefore` checks: a refusal no consent can lift, or else the targets that
   * were found in scope.
   */
  async function checkBeforeConsent(
    args: T,
    target: { kind: string; value: string },
  ): Promise<{ refusal: McpListResult } | { targets: readonly Target[] }> {
    // A refusal no consent can lift comes before everything that could involve a human.
    const early = toolCfg.refuseBefore?.(args);
    if (early !== undefined) {
      await record(name, "refused", { reason: early, target });
      return { refusal: refused(early) };
    }
    // SCOPE before prompting. Asking a human to approve something the operator already forbade
    // cannot change the outcome, and training people to click through prompts that do not
    // matter is how you make the prompts that do matter ineffective.
    const checked = toolCfg.scopeTargetsOf?.(args) ?? [target];
    if (checked.length === 0) {
      await record(name, "refused", { reason: "out of scope", target });
      return {
        refusal: refused(`out of scope: ${name} names no target to check against ${scopeEnv}`),
      };
    }
    const outside = checked.find((t) => !scopeAllows(scope, t.kind, t.value));
    if (outside !== undefined) {
      await record(name, "refused", { reason: "out of scope", target: outside });
      return {
        refusal: refused(`out of scope: ${outside.kind}:${outside.value} is not in ${scopeEnv}`),
      };
    }
    return { targets: checked };
  }

  /** FIRST CALL: nothing has been asked yet. Ends by asking, or by a recorded refusal. */
  async function ask(
    args: T,
    digest: string,
    ctx: McpToolContext,
  ): Promise<McpListResult | McpInputRequired> {
    const target = toolCfg.scopeTargetOf(args);
    const early = await checkBeforeConsent(args, target);
    if ("refusal" in early) return early.refusal;

    // A client that cannot show a prompt is not listed this tool, but it can still name it.
    if (!clientCanPrompt(ctx.clientCapabilities)) {
      await record(name, "refused", { reason: "client cannot prompt", target });
      return refused("this client cannot ask a person to approve a write");
    }

    // BUDGET — a refusal that consent cannot lift comes before consent. Not the last word on
    // the budget, though: see `perform`.
    if (!budget.hasLeft()) return budget.exhausted(name, target, "budget exhausted");

    let summary: Record<string, unknown> | undefined;
    try {
      summary = await toolCfg.summarize?.(args);
    } catch (e) {
      await record(name, "refused", { reason: messageOf(e), target });
      return refused(messageOf(e));
    }
    const now = Date.now();
    await prompts.pruneExpired(now);
    if (prompts.isFull()) {
      await record(name, "refused", { reason: "too many approvals pending", target });
      return refused("too many approvals are pending; answer or wait for the open ones");
    }

    // The slot is taken BEFORE the record is awaited: calls run concurrently, and with an await
    // between the size check and the insert every call in flight passed the check before any of
    // them inserted, so the set could exceed its cap. If the record cannot be written the write
    // is not asked about at all, and the slot is given back.
    const nonce = prompts.hold(now, name, target, summaryJson(summary));
    try {
      await record(name, "requested", { target, params: args });
    } catch (e) {
      prompts.release(nonce);
      throw e;
    }
    return inputRequired({
      inputRequests: { confirm: consentQuestion(toolCfg.mutates, args, summary) },
      requestState: prompts.seal(nonce, digest, now),
    });
  }

  /** Why the approval no longer covers the write, for a tool whose approval is for its summary. */
  async function noLongerAsShown(args: T, shown: string | undefined): Promise<string | undefined> {
    if (toolCfg.approvesSummary !== true) return undefined;
    try {
      if (summaryJson(await toolCfg.summarize?.(args)) === shown) return undefined;
    } catch (e) {
      return `could not check that nothing changed since the approval: ${messageOf(e)}; nothing was written`;
    }
    return "what the prompt showed changed while it was open; nothing was written, so call again to approve it as it is now";
  }

  /** After a state has opened and its nonce is taken: the answer, then the write. */
  async function perform(args: T, prompt: AnsweredPrompt): Promise<McpListResult> {
    const target = toolCfg.scopeTargetOf(args);
    if (!isConsent(prompt.answer)) {
      await record(name, "declined", { target });
      return refused("not approved: the operation was declined, cancelled, or timed out");
    }
    await record(name, "accepted", { target });

    // The arguments are the ones that were asked about (the state's digest says so), but a
    // refusal can have become true while the prompt was open.
    const late = await checkBeforeConsent(args, target);
    if ("refusal" in late) return late.refusal;

    // SPEND — the budget checked AGAIN, and decremented in the same synchronous step: every
    // call in flight passed the first check before any of them got this far, so that check alone
    // cannot hold the cap (see `spendOne`). Spent BEFORE the mutation so a throwing one still
    // consumes budget — otherwise a failing destructive tool could be retried without limit.
    if (!budget.spendOne()) {
      return budget.exhausted(name, target, "budget exhausted after approval");
    }

    // ONE AT A TIME per target, a write that records no pre-state too: run between another's
    // capture and its mutation, it would make that record untrue. The turn starts here and not
    // earlier, so nothing waits on a person, and a refusal never waits.
    return inTurn(late.targets, async () => {
      const stale = await noLongerAsShown(args, prompt.shown);
      if (stale !== undefined) {
        await record(name, "refused", { reason: stale, target });
        return refused(stale);
      }
      return await runApprovedWrite(
        { name, capturePreState: toolCfg.capturePreState, handler, record },
        args,
        target,
      );
    });
  }

  return { ask, perform };
}
