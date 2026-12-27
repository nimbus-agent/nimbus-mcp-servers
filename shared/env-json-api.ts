/**
 * env-json-api — the read-only JSON GET client that 31 connectors had each
 * written out by hand.
 *
 * The shape below appeared, byte for byte, in every one of them:
 *
 * ```ts
 * function apiToken(): string {
 *   const t = process.env["X_TOKEN"]?.trim();
 *   if (t === undefined || t === "") throw new Error("X_TOKEN is not set");
 *   return t;
 * }
 * function authHeader(): Record<string, string> {
 *   return { Authorization: `Bearer ${apiToken()}`, Accept: "application/json" };
 * }
 * async function xGet(path: string): Promise<unknown> {
 *   const res = await fetch(`${BASE}${path}`, { headers: authHeader() });
 *   const text = await res.text();
 *   if (!res.ok) throw new Error(`X ${String(res.status)}: ${text.slice(0, 400)}`);
 *   return JSON.parse(text) as unknown;
 * }
 * ```
 *
 * Only four things ever varied: the base URL, the service label in the error,
 * the auth header, and (never, in practice) the 400-character snippet cap. So
 * those are the inputs and the rest is here once.
 *
 * This is deliberately NOT `rest-tool-kit`'s `makeRestFetcher`. That one returns
 * `{ ok, status, json, text }` for callers that branch on status; these 31
 * connectors all throw on a non-2xx and return parsed JSON, and rewriting their
 * tool bodies to the other contract would have been a behaviour change rather
 * than a deduplication. Both shapes are legitimate; this module owns the
 * throwing one.
 *
 * Environment is read at CALL time, not at module load. That is not incidental:
 * the connectors behaved that way (their `apiToken()` ran per request), tests
 * depend on being able to set the variable after import, and a connector must
 * fail with "X_TOKEN is not set" on the tool call rather than at startup.
 */

import { guardedFetch } from "./guarded-fetch.ts";
import { parseJsonRead } from "./json-read.ts";
import { stripTrailingSlashes } from "./strip-trailing-slashes.ts";

/** Body-snippet length in the thrown error. The value every connector used. */
export const DEFAULT_SNIPPET_MAX = 400;

/**
 * `process.env[name]`, trimmed. Throws `"<name> is not set"` when the variable
 * is absent, empty, or whitespace only.
 *
 * Distinct from `requireProcessEnv` in `mcp-tool-kit`, which does not trim: a
 * variable set to a single space passes that check and then produces an
 * `Authorization: Bearer ` header and a puzzling 401. Every one of the 31
 * connectors trimmed, so trimming is the behaviour being preserved here.
 */
export function requiredEnv(name: string): string {
  const raw = process.env[name]?.trim();
  if (raw === undefined || raw === "") {
    throw new Error(`${name} is not set`);
  }
  return raw;
}

/** `process.env[name]`, trimmed, or `fallback` when absent or empty. */
export function optionalEnv(name: string, fallback: string): string {
  const raw = process.env[name]?.trim();
  return raw === undefined || raw === "" ? fallback : raw;
}

/**
 * `value` of variable `name`, refused when it is not an `http(s)` address or is one with userinfo
 * (`https://user:pass@host`). Credentials in a base URL ride along into every request line and
 * every library error that quotes it; each connector has its own credential variables for them.
 * A bare host (`dbc-1234.cloud.databricks.com`) used to pass here and fail at the first request
 * as `Invalid URL`, which names neither the variable nor what is wrong with it. Either message
 * names the variable, never the value.
 */
function withoutUserinfo(name: string, value: string): string {
  let parsed: URL | undefined;
  try {
    parsed = new URL(value);
  } catch {
    parsed = undefined;
  }
  if (parsed === undefined || (parsed.protocol !== "https:" && parsed.protocol !== "http:")) {
    throw new Error(`${name} must be a full address that starts with https:// (or http://)`);
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new Error(
      `${name} must not carry credentials; set them in the connector's credential variables instead`,
    );
  }
  return value;
}

/**
 * A required base URL from the environment, with trailing slashes stripped so
 * `${base}${path}` cannot produce a double slash. A URL carrying credentials is refused.
 */
export function requiredBaseUrl(name: string): string {
  return stripTrailingSlashes(withoutUserinfo(name, requiredEnv(name)));
}

/** An optional base URL from the environment, trailing slashes stripped, credentials refused. */
export function optionalBaseUrl(name: string, fallback: string): string {
  return stripTrailingSlashes(withoutUserinfo(name, optionalEnv(name, fallback)));
}

/** Builds the request headers. Called per request, so it reads env at call time. */
export type HeaderFactory = () => Record<string, string>;

/**
 * `{ [header]: "<scheme> <token>", Accept: "application/json", ...extra }` where
 * `token` is the trimmed value of `env`.
 *
 * `scheme` is the RFC 7235 auth scheme — `"Bearer"` for most, but the tree also
 * contains `"Token"` (Readwise, dbt, Flagsmith) and lowercase `"token"` (Snyk),
 * which are what those APIs actually accept and so are not normalised. Pass
 * `scheme: ""` for the APIs that want the bare credential with no scheme
 * (Bitrise, LaunchDarkly), and `header` for the ones that use their own header
 * instead of `Authorization` (Codemagic, Dependency-Track, Metabase, Zotero).
 */
export function envAuthHeaders(cfg: {
  readonly env: string;
  readonly scheme?: string;
  readonly header?: string;
  readonly extra?: Record<string, string>;
}): HeaderFactory {
  const header = cfg.header ?? "Authorization";
  const scheme = cfg.scheme ?? "Bearer";
  return (): Record<string, string> => {
    const token = requiredEnv(cfg.env);
    return {
      [header]: scheme === "" ? token : `${scheme} ${token}`,
      Accept: "application/json",
      ...cfg.extra,
    };
  };
}

/** How long the default transport waits for an answer, body included. The SDK's own default. */
export const DEFAULT_TIMEOUT_MS = 15_000;

/**
 * The fetch the getter and the poster use. Defaults to the global `fetch`: under a time limit
 * for a GET or HEAD ({@link JsonApiConfig.timeoutMs}), so a server that stops answering fails
 * the tool call instead of hanging it, whether it stops before the headers or in the middle of
 * the body; and with no limit for any other method, since cutting a write off would hide
 * whether it was applied.
 *
 * A seam because some connectors bring their own transport (argocd, flux, mlflow and unleash the
 * SDK's `fetchWithTimeout`, for writes too; datadog and cloudhealth for the POSTs that read;
 * vantage a rate limiter). A supplied transport is used as it is: no limit is added to it.
 */
export type JsonFetch = (url: string, init: RequestInit) => Promise<Response>;

export interface JsonApiConfig {
  /**
   * Base URL the path is appended to. A function when the base itself comes
   * from the environment, so it is resolved per request rather than at import.
   */
  readonly base: string | (() => string);
  /** Service name that prefixes a failure, e.g. `"Stripe 404: ..."`. */
  readonly label: string;
  readonly headers: HeaderFactory;
  /** Body-snippet length in the error. Defaults to {@link DEFAULT_SNIPPET_MAX}. */
  readonly snippetMax?: number;
  /** Overrides the global `fetch` — see {@link JsonFetch}. */
  readonly fetch?: JsonFetch;
  /**
   * How long the default transport waits for the whole answer to a GET or HEAD, in ms. Defaults
   * to {@link DEFAULT_TIMEOUT_MS}. Ignored when `fetch` is supplied.
   */
  readonly timeoutMs?: number;
}

/** `15 s` for whole seconds, `80 ms` otherwise. */
function waited(ms: number): string {
  return ms % 1000 === 0 ? `${String(ms / 1000)} s` : `${String(ms)} ms`;
}

/** Whether `err` is the abort `AbortSignal.timeout` raises. */
function isTimeout(err: unknown): boolean {
  return err instanceof Error && err.name === "TimeoutError";
}

/**
 * The default transport for ONE read: the global `fetch` (read per request, so a stub sees each
 * one) under `limit`, a signal made once when the read starts. Every redirect hop is sent under
 * that same signal, so the limit is on the whole answer: a signal made per hop gave each
 * redirect a full limit of its own. The signal also ends a body that stalls, which a timer
 * cleared when the headers arrive would not. A signal the caller set still counts.
 */
function fetchUnder(limit: AbortSignal): JsonFetch {
  return (url, init) => {
    const signal =
      init.signal === undefined || init.signal === null
        ? limit
        : AbortSignal.any([init.signal, limit]);
    return fetch(url, { ...init, signal });
  };
}

/**
 * One request against `config`, shared by the getter and the poster: resolve the
 * base, send what `init` builds from the request headers, and return the body
 * text — throwing `"<errorPrefix> <status>: <body snippet>"` on any non-2xx.
 *
 * The base is resolved BEFORE the headers are built, so a connector missing both
 * its URL and its credential names the URL first, as every hand-written copy did.
 */
function sendFor(
  config: JsonApiConfig,
): (
  path: string,
  init: (headers: Record<string, string>) => RequestInit,
  errorPrefix: string,
) => Promise<string> {
  const { base, headers } = config;
  const snippetMax = config.snippetMax ?? DEFAULT_SNIPPET_MAX;
  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const writeFetch = config.fetch ?? ((url, init) => fetch(url, init));
  return async (path, init, errorPrefix) => {
    const root = typeof base === "string" ? base : base();
    // A credential must go only where the base names, and a runtime follows a 3xx by default
    // (re-sending a custom header such as LaunchDarkly's bare Authorization or Flagsmith's Token
    // to whatever Location says). So a mutation's 3xx is refused outright, and a GET follows only
    // a same-origin Location or the same host's http -> https upgrade, at most 3 hops, each hop asked for manually.
    const reqInit = init(headers());
    const url = `${root}${path}`;
    const method = (reqInit.method ?? "GET").toUpperCase();
    const isRead = method === "GET" || method === "HEAD";
    let res: Response;
    let text: string;
    try {
      res = isRead
        ? await guardedFetch(errorPrefix, url, reqInit, {
            // The limit starts here, once, for every hop and for the body read below.
            fetch: config.fetch ?? fetchUnder(AbortSignal.timeout(timeoutMs)),
            requireSecureBase: false,
          })
        : await writeFetch(url, { ...reqInit, redirect: "manual" });
      if (res.status >= 300 && res.status < 400) {
        throw new Error(
          `${errorPrefix}: the server answered with a redirect (${String(res.status)}); the write may or may not have been applied`,
        );
      }
      // Inside the same limit: the signal ends a body that stalls, and that is a timeout too.
      text = await res.text();
    } catch (err) {
      // Only the limit set here is reworded: a supplied transport's own failure, and any failure
      // of a write (which has no limit here), passes as it is.
      if (config.fetch !== undefined || !isRead || !isTimeout(err)) throw err;
      throw new Error(`${errorPrefix}: no answer within ${waited(timeoutMs)}`);
    }
    if (!res.ok) {
      throw new Error(`${errorPrefix} ${String(res.status)}: ${text.slice(0, snippetMax)}`);
    }
    return text;
  };
}

/**
 * The HTTP status of an error the getter or sender of the API labelled `label` threw
 * (`<label> <status>: …` or `<label> <METHOD> <path> <status>: …`), read from the anchored prefix
 * only, so a body that merely quotes a status is never mistaken for one. Undefined for any other
 * error.
 */
export function jsonApiStatus(label: string, err: unknown): number | undefined {
  if (!(err instanceof Error) || !err.message.startsWith(`${label} `)) return undefined;
  const m = /^(?:[A-Z]+ \S+ )?(\d{3}):/.exec(err.message.slice(label.length + 1));
  return m === null ? undefined : Number(m[1]);
}

/**
 * A `(path) => Promise<unknown>` GET client for `config`. Resolves to the parsed
 * JSON body, and throws `"<label> <status>: <body snippet>"` on any non-2xx. A 2xx
 * body that is not JSON (a sign-in page, say) throws too, naming the service.
 *
 * `path` is appended to the base as given — callers build it, and must
 * `encodeURIComponent` any user-supplied segment, exactly as before.
 */
export function createJsonGetter(config: JsonApiConfig): (path: string) => Promise<unknown> {
  const { label } = config;
  const send = sendFor(config);
  return async (path: string): Promise<unknown> =>
    parseJsonRead(label, await send(path, (headers) => ({ headers }), label));
}

/**
 * A `(method, path, body, extraHeaders?) => Promise<unknown>` JSON client for any mutating verb
 * (PATCH, PUT, DELETE, POST). `Content-Type: application/json` is the default and `extraHeaders`
 * override it key for key (LaunchDarkly's semantic patch needs `application/json;
 * domain-model=launchdarkly.semanticpatch`). Resolves to the parsed response, `{}` when empty.
 *
 * Throws `"<errorPrefix> <status>: <body snippet>"`; the prefix defaults to
 * `"<label> <method> <path>"` and is taken explicitly so {@link createJsonPoster} keeps its own
 * `"<label> <path>"` format. A 3xx is refused, never followed (see `sendFor`).
 */
export function createJsonSender(
  config: JsonApiConfig,
  errorPrefix: (method: string, path: string) => string = (method, path) =>
    `${config.label} ${method} ${path}`,
): (
  method: string,
  path: string,
  body: unknown,
  extraHeaders?: Record<string, string>,
) => Promise<unknown> {
  const send = sendFor(config);
  return async (method, path, body, extraHeaders) => {
    const text = await send(
      path,
      // An `undefined` body is a bodiless request (Netlify's build trigger, Vercel's promote): no
      // entity, so no Content-Type either, which a server may read as a body that must parse.
      (headers) =>
        body === undefined
          ? { method, headers: { ...headers, ...extraHeaders } }
          : {
              method,
              headers: { ...headers, "Content-Type": "application/json", ...extraHeaders },
              body: JSON.stringify(body),
            },
      errorPrefix(method, path),
    );
    return parsedOrEmpty(text);
  };
}

/**
 * A 2xx body as JSON, or `{}` when it is empty or not JSON. The write was applied either way, and a
 * throw here would invite the caller to retry it (a duplicate build, a second invitation email).
 */
function parsedOrEmpty(text: string): unknown {
  if (text === "") return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return {};
  }
}

/**
 * The mutating twin of {@link createJsonGetter}: a `(path, body) => Promise<unknown>`
 * POST client that sends `body` as JSON (adding `Content-Type: application/json` to
 * the request headers) and resolves to the parsed response — `{}` when the response
 * body is empty, as a mutation's often is.
 *
 * Throws `"<label> <path> <status>: <body snippet>"` on any non-2xx: unlike the
 * getter's, the message names the path, so a failed mutation says which endpoint
 * refused it. The argocd and mlflow write tools each carried a copy of this.
 */
export function createJsonPoster(
  config: JsonApiConfig,
): (path: string, body: unknown) => Promise<unknown> {
  const send = createJsonSender(config, (_method, path) => `${config.label} ${path}`);
  return (path: string, body: unknown): Promise<unknown> => send("POST", path, body);
}
