/** The approval prompts that are open: their cap, their expiry and their sealed states. */

import { randomBytes, randomUUID } from "node:crypto";
import {
  McpStateError,
  type McpToolContext,
  openState,
  sealState,
} from "@nimbus-dev/sdk/mcp-server";

import type { ConsentContext } from "./record.ts";

/** How long an approval prompt may stay open before its state stops opening. */
export const CONSENT_TTL_MS = 300_000;

/**
 * How many approval prompts one process keeps open at once. A stdio server has one peer, so a full
 * set is that peer's own doing. When it is full a NEW call is refused; an open prompt is never
 * dropped to make room, since that would let a flood of calls cancel a prompt a person is reading.
 */
export const MAX_PENDING_CONSENTS = 256;

/**
 * Who a sealed consent state is issued to. A stdio server has exactly one peer, the process on the
 * other end of the pipe; the name a client declares is its own claim, so it is not a principal.
 */
const CONSENT_PRINCIPAL = "stdio";

/** One approval prompt that is open: issued, not yet answered, not yet expired. */
type PendingConsent = {
  readonly expiresAt: number;
  readonly tool: string;
  readonly target: { kind: string; value: string };
  /** The summary the person was shown, as JSON; undefined when there was none. */
  readonly shown: string | undefined;
};

/** An answered prompt: the answer, and what was on it. */
export type AnsweredPrompt = { readonly answer: unknown; readonly shown: string | undefined };

/** The approval prompts one registrar has open, and the sealed states that answer them. */
export function createOpenPrompts(record: ConsentContext["record"]) {
  // The key every consent state of this process is sealed under. Made here and never stored: a
  // restarted connector refuses every state its predecessor issued.
  const stateKey = randomBytes(32);
  const pending = new Map<string, PendingConsent>();

  return {
    /** Drops the prompts whose state can no longer open, each recorded as declined. */
    async pruneExpired(now: number): Promise<void> {
      const expired: PendingConsent[] = [];
      for (const [nonce, entry] of pending) {
        if (entry.expiresAt <= now) {
          pending.delete(nonce);
          expired.push(entry);
        }
      }
      for (const entry of expired) {
        const detail = { reason: "expired unanswered", target: entry.target };
        await record(entry.tool, "declined", detail); // NOSONAR S9382: audit records are hash-chained, so they are appended one at a time, in order.
      }
    },

    isFull(): boolean {
      return pending.size >= MAX_PENDING_CONSENTS;
    },

    /** Takes a slot for one prompt and returns its nonce. Synchronous: see the caller. */
    hold(
      now: number,
      tool: string,
      target: PendingConsent["target"],
      shown: string | undefined,
    ): string {
      const nonce = randomUUID();
      pending.set(nonce, { expiresAt: now + CONSENT_TTL_MS, tool, target, shown });
      return nonce;
    },

    release(nonce: string): void {
      pending.delete(nonce);
    },

    /**
     * The state the client carries for one prompt. Bound to the tool and the exact arguments (the
     * digest), to the pipe's one peer, and to five minutes. It holds only the nonce: a state is
     * readable by whoever carries it. `now` is the clock the slot was held at, so the state and its
     * pending entry expire at the same instant: a state can never still open after its entry has
     * been pruned.
     */
    seal(nonce: string, digest: string, now: number): string {
      return sealState(
        stateKey,
        { n: nonce },
        {
          principal: CONSENT_PRINCIPAL,
          ttlMs: CONSENT_TTL_MS,
          requestDigest: digest,
          now: () => now,
        },
      );
    },

    /**
     * RETRY: the call came back with an answer. Nothing about it is believed until its state has
     * opened, and a state that does not open is a protocol error that records NOTHING: a request
     * that proved nothing must not be able to write to the audit log.
     */
    redeem(digest: string, ctx: McpToolContext): AnsweredPrompt {
      if (ctx.requestState === undefined || ctx.inputResponses === undefined) {
        throw new McpStateError("malformed");
      }
      const opened = openState(stateKey, ctx.requestState, {
        principal: CONSENT_PRINCIPAL,
        requestDigest: digest,
      });
      const nonce =
        typeof opened === "object" && opened !== null
          ? (opened as Record<string, unknown>)["n"]
          : undefined;
      // Taken in the same synchronous step as the open: of two concurrent retries of one state,
      // one finds the nonce and the other does not. A spent or pruned nonce is a state that no
      // longer names an open prompt.
      const prompt = typeof nonce === "string" ? pending.get(nonce) : undefined;
      if (typeof nonce !== "string" || prompt === undefined) {
        throw new McpStateError("mismatch");
      }
      pending.delete(nonce);
      return { answer: ctx.inputResponses["confirm"], shown: prompt.shown };
    },
  };
}

export type OpenPrompts = ReturnType<typeof createOpenPrompts>;
