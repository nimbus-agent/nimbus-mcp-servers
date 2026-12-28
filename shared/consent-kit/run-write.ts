/** The last step of a standalone write: pre-state, mutation, record. */

import type { McpListResult } from "@nimbus-dev/sdk/connector-kit";
import { messageOf } from "../error-text.ts";
import { type ConsentContext, recordFailure } from "./record.ts";
import type { WriteToolConfig } from "./write-config.ts";

/**
 * The approved, paid-for write: capture what it is about to destroy, run it, record the outcome.
 */
export async function runApprovedWrite<T>(
  call: {
    readonly name: string;
    readonly capturePreState: WriteToolConfig<T>["capturePreState"];
    readonly handler: (args: T) => Promise<McpListResult>;
    readonly record: ConsentContext["record"];
  },
  args: T,
  target: { kind: string; value: string },
): Promise<McpListResult> {
  const { name, capturePreState, handler, record } = call;
  // PRE-STATE — after approval, before the mutation, so an unrecoverable action leaves a
  // record of what it destroyed. Capture failure is NOT fatal: refusing here would turn a
  // transient read error into a blocked action the owner already approved.
  let preState: Record<string, unknown> = {};
  if (capturePreState !== undefined) {
    try {
      preState = await capturePreState(args);
    } catch (e) {
      preState = { captureFailed: messageOf(e) };
    }
  }

  // MUTATE.
  let result: McpListResult;
  try {
    result = await handler(args);
  } catch (e) {
    return recordFailure(record, name, { target, preState, error: messageOf(e) }, e);
  }
  // Outside the `try`: the mutation has happened, so a failure to RECORD it must not be
  // recorded as the mutation failing, which it was when both shared one `catch`. The call still
  // rejects, saying the write ran, so it is not taken for one that is safe to try again.
  try {
    await record(name, "executed", { target, preState });
  } catch (e) {
    throw new Error(`${name} ran, but recording that it ran failed: ${messageOf(e)}`, {
      cause: e,
    });
  }
  return result;
}
