/**
 * What every gcp cost tool group shares about calling Google: the dependencies they are handed, the
 * page cursor they take, and a Google API failure in the caller's words.
 */
import { z } from "zod";
import type { WriteToolRegistrar } from "../../../../shared/consent-kit.ts";
import type { createZodToolRegistrar } from "../../../../shared/mcp-tool-kit.ts";
import { GoogleApiError, type GoogleCall } from "../google-api.ts";

export interface GcpCostToolDeps {
  readonly google: GoogleCall;
  readonly now: () => number;
}

/** The two registrars, and what the tools call Google and read the clock with. */
export interface GcpCostContext extends GcpCostToolDeps {
  readonly reg: ReturnType<typeof createZodToolRegistrar>;
  readonly registerWriteTool: WriteToolRegistrar;
}

export const cursor = z.string().min(1).max(4096);

/** A GoogleApiError as the caller should read it; any other error is passed on as it is. */
export function googleFailure(e: unknown): never {
  if (e instanceof GoogleApiError && e.status === 429) {
    const wait =
      e.retryAfterSeconds === null
        ? "try again later"
        : `try again in ${String(e.retryAfterSeconds)} seconds`;
    throw new Error(`Google is throttling these requests (429): ${wait}`);
  }
  throw e;
}

/** A 404 as "not found" in the caller's words; anything else as {@link googleFailure} reads it. */
export async function googleOrNotFound<T>(fn: () => Promise<T>, notFound: string): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof GoogleApiError && e.status === 404) throw new Error(notFound);
    return googleFailure(e);
  }
}

export async function googleOrExplain<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    return googleFailure(e);
  }
}

/**
 * An etag that no longer matches: a 409 (ABORTED) or a 412, or a 400 FAILED_PRECONDITION, which is
 * how Google's JSON APIs send FAILED_PRECONDITION.
 */
export const isConflict = (e: unknown): e is GoogleApiError =>
  e instanceof GoogleApiError &&
  (e.status === 409 ||
    e.status === 412 ||
    (e.status === 400 && e.reason === "FAILED_PRECONDITION"));
