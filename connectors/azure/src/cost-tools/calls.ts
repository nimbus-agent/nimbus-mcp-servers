/**
 * What every azure cost tool group shares about calling ARM: the dependencies they are handed, the
 * page cursor they take, and an ARM failure in the caller's words.
 */
import { z } from "zod";
import type { WriteToolRegistrar } from "../../../../shared/consent-kit.ts";
import type { createZodToolRegistrar } from "../../../../shared/mcp-tool-kit.ts";
import { type ArmCall, ArmError } from "../arm.ts";

export interface AzureCostToolDeps {
  readonly arm: ArmCall;
  readonly now: () => number;
}

/** The two registrars, and what the tools call ARM and read the clock with. */
export interface AzureCostContext extends AzureCostToolDeps {
  readonly reg: ReturnType<typeof createZodToolRegistrar>;
  readonly registerWriteTool: WriteToolRegistrar;
}

export const cursor = z.string().min(1).max(4096);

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
