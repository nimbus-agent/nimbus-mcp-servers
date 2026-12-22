import { fetchWithTimeout } from "@nimbus-dev/sdk/connector-kit";
import { MAX_EPOCH_MS } from "../../../../shared/cost-kit.ts";
import {
  createJsonGetter,
  createJsonSender,
  envAuthHeaders,
  type JsonFetch,
} from "../../../../shared/env-json-api.ts";

/**
 * Vantage API v2 (https://api.vantage.sh/v2, OpenAPI 3.0.1). Every request is a GET except the
 * three budget writes, which go through the consent kit's write registrar.
 *
 * Every reply shape here was written from Vantage's published OpenAPI file, not from a live
 * account (UNVERIFIED against one). `Authorization: Bearer <token>` is from the authentication
 * docs page; the OpenAPI file declares only an `oauth2` scheme (UNVERIFIED against a live account).
 */
const API_BASE = "https://api.vantage.sh/v2";
const COSTS_PATH = "/v2/costs";

/**
 * The HTTP status of an error the shared getter or sender threw (`Vantage <status>: …` or
 * `Vantage <METHOD> <path> <status>: …`), read from the anchored prefix only, so a body that
 * merely quotes a status is never mistaken for one. Undefined for any other error.
 */
export function vantageStatus(err: unknown): number | undefined {
  if (!(err instanceof Error)) return undefined;
  const m = /^Vantage (?:[A-Z]+ \S+ )?(\d{3}):/.exec(err.message);
  return m === null ? undefined : Number(m[1]);
}

/** `fn`'s result, with a 404 rethrown as `missing` (the message names what was asked for). */
export async function orNotFound<T>(fn: () => Promise<T>, missing: string): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (vantageStatus(err) === 404) throw new Error(missing);
    throw err;
  }
}

/** The two clock seams a test replaces. */
export interface VantageDeps {
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
}

/**
 * Minimum gap between two GET /costs requests. The docs give the Cost Report endpoints 5 requests
 * per 5 s (and 1,000 per hour overall); whether /costs counts toward the first is UNVERIFIED, so
 * the connector paces it regardless.
 */
const COSTS_MIN_GAP_MS = 1200;

/** The reply to a 429 as an error: names the reset time from `x-rate-limit-reset` (unix seconds). */
function rateLimitError(reset: string | null): Error {
  const seconds = reset === null || reset.trim() === "" ? Number.NaN : Number(reset);
  const known = Number.isFinite(seconds) && seconds > 0 && seconds < MAX_EPOCH_MS / 1000;
  return new Error(
    known
      ? `Vantage 429: rate limited; the limit resets at ${new Date(seconds * 1000).toISOString()}`
      : "Vantage 429: rate limited; the reset time is unknown",
  );
}

/**
 * The transport handed to the JSON getter. It spaces GET /costs requests at least
 * {@link COSTS_MIN_GAP_MS} apart (the slot is reserved before the wait, so concurrent calls queue),
 * and turns the first 429 on any endpoint into an error naming the reset time. A 429 is never
 * retried and its body is never read, so nothing the server echoes reaches the caller.
 * `x-rate-limit-reset` is from Vantage's rate-limiting docs page, not the OpenAPI file (UNVERIFIED).
 */
function vantageFetch(deps: VantageDeps): JsonFetch {
  let nextCostSlot = Number.NEGATIVE_INFINITY;
  return async (url, init) => {
    if (new URL(url).pathname === COSTS_PATH) {
      const now = deps.now();
      const slot = Math.max(now, nextCostSlot);
      nextCostSlot = slot + COSTS_MIN_GAP_MS;
      if (slot > now) {
        await deps.sleep(slot - now);
      }
    }
    const res = await fetchWithTimeout(url, init);
    if (res.status === 429) {
      throw rateLimitError(res.headers.get("x-rate-limit-reset"));
    }
    return res;
  };
}

/** The JSON getter and sender every Vantage request goes through, sharing one pacing state. */
export function createVantageApi(deps: VantageDeps) {
  const api = {
    base: API_BASE,
    label: "Vantage",
    headers: envAuthHeaders({ env: "VANTAGE_API_TOKEN" }),
    fetch: vantageFetch(deps),
  };
  return { get: createJsonGetter(api), send: createJsonSender(api) };
}

export type VantageGet = ReturnType<typeof createVantageApi>["get"];
export type VantageSend = ReturnType<typeof createVantageApi>["send"];
