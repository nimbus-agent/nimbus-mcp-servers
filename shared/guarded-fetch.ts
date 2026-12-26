/**
 * guarded-fetch — a `fetch` that never lets a redirect carry a credential to another origin.
 *
 * A runtime follows a 3xx by default, and the Fetch spec strips only the `Authorization` header on
 * a cross-origin hop: a custom credential header (GitLab's `PRIVATE-TOKEN`) goes along to whatever
 * `Location` names. So every credentialed request here asks for `redirect: "manual"` and decides
 * itself:
 *
 * - a redirect on a mutation (anything but GET/HEAD) is refused: replaying a write is not ours to
 *   decide, and the credential must not follow it;
 * - a redirect on a GET/HEAD is followed (at most {@link MAX_REDIRECT_HOPS} times) only when the
 *   `Location` resolves to the SAME origin as the request, or is the same host's http -> https
 *   upgrade (same hostname, same explicit port or both default); https -> http and any other
 *   target is refused and nothing is sent there. The request headers (credentials included) are
 *   re-sent unchanged, and only ever to that host;
 * - a request to a plain-http origin that is not loopback is refused before it is sent, since it
 *   would put the credential on the wire in clear.
 */

import { fetchWithTimeout } from "@nimbus-dev/sdk/connector-kit";

/** Followed redirects allowed on one GET/HEAD; the next one is refused. */
export const MAX_REDIRECT_HOPS = 3;

/** Per-request timeout when the caller supplies no transport; the SDK's default for every connector. */
const DEFAULT_TIMEOUT_MS = 15_000;

const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

function isLoopbackHost(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
}

/** Whether `url` is https, or http to a loopback host: the rule `secureBaseRefusal` words. */
export function isSecureBase(url: URL): boolean {
  return url.protocol === "https:" || (url.protocol === "http:" && isLoopbackHost(url.hostname));
}

/**
 * The refusal text unless `url` is https, or http to a loopback host; `undefined` when it is usable.
 * The one rule: a first-layer check before a prompt calls it, and so does the transport.
 */
export function secureBaseRefusal(label: string, url: URL): string | undefined {
  if (isSecureBase(url)) return undefined;
  return `${label} base URL must be https (or loopback http); refused`;
}

/** Throws unless `url` is https, or http to a loopback host. */
function assertSecureTransport(label: string, url: URL): void {
  const refusal = secureBaseRefusal(label, url);
  if (refusal !== undefined) throw new Error(refusal);
}

export interface GuardedFetchOptions {
  /** The transport to use. Defaults to the SDK's `fetchWithTimeout` (15 s per request, per hop). */
  readonly fetch?: (url: string, init: RequestInit) => Promise<Response>;
  /**
   * Refuse a first request to a plain-http, non-loopback origin. Defaults to true. The JSON GET
   * client turns it off: its callers have always been allowed a self-hosted http base, so only
   * what a redirect points at is the new decision.
   */
  readonly requireSecureBase?: boolean;
  /**
   * The request is a READ sent as a POST (a search or filter endpoint). Its redirect is refused
   * exactly as a write's is; only the message differs, since nothing was written.
   */
  readonly read?: boolean;
}

type Transport = (url: string, init: RequestInit) => Promise<Response>;

/**
 * The default transport: the SDK's `fetchWithTimeout`, whose expiry is a bare "The operation was
 * aborted." Reworded to name the service and the wait. For a write it also says what is not known:
 * the request was sent, so it may have been applied. An abort the caller asked for passes as it is.
 */
function timedTransport(label: string, isRead: boolean): Transport {
  return async (url, init) => {
    try {
      return await fetchWithTimeout(url, init, DEFAULT_TIMEOUT_MS);
    } catch (err) {
      const expired = err instanceof Error && err.name === "AbortError";
      if (!expired || init.signal?.aborted === true) throw err;
      const unknown = isRead ? "" : "; the write may or may not have been applied";
      throw new Error(
        `${label}: no answer within ${String(DEFAULT_TIMEOUT_MS / 1000)} s${unknown}`,
      );
    }
  };
}

/** Phase 2: send one hop with `redirect: "manual"`, so no runtime follows anything on its own. */
function sendHop(doFetch: Transport, url: URL, init: RequestInit): Promise<Response> {
  return doFetch(url.toString(), { ...init, redirect: "manual" });
}

/** Phase 3a: a redirect on a mutation is never followed, and the credential never goes along. */
function assertReadRedirect(label: string, method: string, status: number, read = false): void {
  if (method === "GET" || method === "HEAD") return;
  const outcome = read
    ? "refused (a read: nothing was written)"
    : "the write may or may not have been applied";
  throw new Error(`${label} answered a ${method} with a redirect (${String(status)}); ${outcome}`);
}

/** Phase 3b: the `Location` the redirect names. */
function requireLocation(label: string, res: Response): string {
  const location = res.headers.get("location");
  if (location === null || location === "") {
    throw new Error(`${label} sent a redirect without a Location; refused`);
  }
  return location;
}

/** Phase 3c: at most {@link MAX_REDIRECT_HOPS} followed redirects; `hop` counts those already followed. */
function assertHopBudget(label: string, hop: number): void {
  if (hop >= MAX_REDIRECT_HOPS) throw new Error(`${label} sent too many redirects; refused`);
}

/** Phase 3d: resolve `location` against the URL that answered. */
function resolveNext(label: string, location: string, current: URL): URL {
  try {
    return new URL(location, current);
  } catch {
    throw new Error(`${label} redirected to an invalid URL; refused`);
  }
}

/**
 * Phase 3e: the target must be the same origin (a plain-http base was only reachable with
 * requireSecureBase off, or is loopback), plus ONE widening: the same host's http -> https upgrade.
 * Never https -> http; anything else is refused and nothing is sent there.
 */
function assertSameOriginOrUpgrade(label: string, current: URL, next: URL): void {
  if (!isSameOriginOrUpgrade(current, next)) {
    throw new Error(`${label} redirected to another origin; refused`);
  }
}

/** True when `next` is `current`'s origin, or the same host's http -> https upgrade. */
export function isSameOriginOrUpgrade(current: URL, next: URL): boolean {
  const sameOrigin = next.origin === current.origin;
  const httpsUpgrade =
    current.protocol === "http:" &&
    next.protocol === "https:" &&
    next.hostname === current.hostname &&
    next.port === current.port;
  return sameOrigin || httpsUpgrade;
}

/**
 * `fetch(url, init)` with the redirect policy above. `label` names the service in a refusal
 * ("GitLab redirected a POST; refused"). Resolves to the final non-redirect response.
 *
 * The order of the checks is the policy; read it top to bottom in the loop.
 */
export async function guardedFetch(
  label: string,
  url: string,
  init: RequestInit = {},
  options: GuardedFetchOptions = {},
): Promise<Response> {
  const method = (init.method ?? "GET").toUpperCase();
  const isRead = method === "GET" || method === "HEAD" || options.read === true;
  const doFetch: Transport = options.fetch ?? timedTransport(label, isRead);
  let current = new URL(url);
  // Phase 1: the base itself.
  if (options.requireSecureBase !== false) assertSecureTransport(label, current);
  for (let hop = 0; ; hop += 1) {
    const res = await sendHop(doFetch, current, init);
    if (!REDIRECT_STATUSES.has(res.status)) return res;
    assertReadRedirect(label, method, res.status, options.read === true);
    const location = requireLocation(label, res);
    assertHopBudget(label, hop);
    const next = resolveNext(label, location, current);
    assertSameOriginOrUpgrade(label, current, next);
    current = next;
  }
}
