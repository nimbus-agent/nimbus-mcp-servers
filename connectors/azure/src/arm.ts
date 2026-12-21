/**
 * The ARM transport of the azure cost tools: a management-scope token, and one HTTPS request per
 * call to management.azure.com.
 *
 * The token (owner, 2026-12-21: HTTPS rather than the az CLI). When AZURE_TENANT_ID,
 * AZURE_CLIENT_ID and AZURE_CLIENT_SECRET are all set, as the gateway sets them at spawn, the
 * OAuth 2.0 client-credentials grant is used (https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-client-creds-grant-flow):
 * the secret travels only in the form body of a POST to login.microsoftonline.com, which never
 * follows a redirect. When one or two are set, the call fails naming the missing ones, rather than
 * quietly using another identity. When none is, `az account get-access-token` is asked (no caller
 * value in its argv), for a user who has only run `az login`. The token is kept in memory, reused
 * until 60 s before it expires, dropped on a 401, and never written to a result, an error or a log.
 *
 * The request. Every method is sent with `redirect: "manual"` and any 3xx is refused, so the bearer
 * token never reaches a host a reply names. The path is the tool's own, built by `arm-paths.ts`;
 * every query value is encoded, so a model-chosen cursor cannot add a parameter. A
 * `nextLink` is never fetched: {@link skipTokenOf} reads its token, and the tool rebuilds its URL.
 */
import { runCliJsonThrowing } from "../../../shared/run-cli-json.ts";

export const ARM_BASE = "https://management.azure.com";
const LOGIN_BASE = "https://login.microsoftonline.com";
const MANAGEMENT_SCOPE = "https://management.azure.com/.default";
const TOKEN_TIMEOUT_MS = 60_000;
const ARM_TIMEOUT_MS = 30_000;
const REFRESH_MARGIN_MS = 60_000;
const SNIPPET_MAX = 400;
const SP_VARS = ["AZURE_TENANT_ID", "AZURE_CLIENT_ID", "AZURE_CLIENT_SECRET"] as const;
/** Read in this order on a 429; the first positive integer wins. */
const RETRY_HEADERS = [
  "x-ms-ratelimit-microsoft.costmanagement-qpu-retry-after",
  "x-ms-ratelimit-microsoft.costmanagement-entity-retry-after",
  "x-ms-ratelimit-microsoft.costmanagement-tenant-retry-after",
  "retry-after",
] as const;

export type ArmFetch = (url: string, init: RequestInit) => Promise<Response>;
export type ArmMethod = "GET" | "PUT" | "POST" | "DELETE";

/** A non-2xx (or refused) ARM answer. `retryAfterSeconds` is set only from a 429's headers. */
export class ArmError extends Error {
  readonly status: number;
  readonly retryAfterSeconds: number | null;
  constructor(message: string, status: number, retryAfterSeconds: number | null = null) {
    super(message);
    this.name = "ArmError";
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export interface ArmDeps {
  readonly fetch?: ArmFetch;
  /** The `az account get-access-token` reply; replaced by a test. */
  readonly azToken?: () => Promise<unknown>;
  /** Read at call time, so a test (or a changed environment) is seen on the next call. */
  readonly env?: () => Record<string, string | undefined>;
  readonly now?: () => number;
  /** How long `az account get-access-token` may take; default 60 s, as for the login host. */
  readonly tokenTimeoutMs?: number;
}

export interface ArmReply {
  readonly status: number;
  /** The parsed JSON body; null for a 204 or an empty or non-JSON body. */
  readonly body: unknown;
}

export type ArmCall = (
  method: ArmMethod,
  path: string,
  query: Record<string, string>,
  body?: unknown,
  opts?: { readonly headers?: Record<string, string>; readonly timeoutMs?: number },
) => Promise<ArmReply>;

interface Token {
  readonly value: string;
  /** Epoch ms; null: use for this call only. */
  readonly expiresAt: number | null;
}

function defaultAzToken(): Promise<unknown> {
  return runCliJsonThrowing(
    [
      "az",
      "account",
      "get-access-token",
      "--resource",
      "https://management.azure.com/",
      "-o",
      "json",
    ],
    { ...process.env },
  );
}

function record(v: unknown): Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}

/** A positive finite number, from a number or a plain numeric string. */
function positiveNumber(v: unknown): number | null {
  const n =
    typeof v === "number" ? v : typeof v === "string" && /^\d+$/.test(v) ? Number(v) : Number.NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
}

const TENANT_RE = /^[0-9a-fA-F-]{36}$|^[A-Za-z0-9.-]+$/;
const OAUTH_CODE_RE = /^[A-Za-z0-9_.-]{1,64}$/;
const QUERY_KEY_RE = /^\$?[A-Za-z][A-Za-z0-9-]*$/;

function timeoutSignal(ms: number): AbortSignal {
  return AbortSignal.timeout(ms);
}

async function oauthCode(res: Response): Promise<string> {
  try {
    const code = record(JSON.parse(await res.text()))["error"];
    return typeof code === "string" && OAUTH_CODE_RE.test(code) ? ` ${code}` : "";
  } catch {
    return "";
  }
}

async function servicePrincipalToken(
  fetchImpl: ArmFetch,
  tenant: string,
  clientId: string,
  secret: string,
  now: number,
): Promise<Token> {
  if (!TENANT_RE.test(tenant) || tenant === "." || tenant === "..") {
    throw new Error("AZURE_TENANT_ID is not a tenant id or domain");
  }
  const res = await fetchImpl(`${LOGIN_BASE}/${tenant}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      client_id: clientId,
      client_secret: secret,
      scope: MANAGEMENT_SCOPE,
    }).toString(),
    redirect: "manual",
    signal: timeoutSignal(TOKEN_TIMEOUT_MS),
  });
  if (res.status >= 300 && res.status < 400) {
    throw new Error(
      `Azure sign-in answered with a redirect (${String(res.status)}); it was not followed, so the secret was not sent again`,
    );
  }
  if (!res.ok) {
    throw new Error(
      `Azure sign-in failed (${String(res.status)}${await oauthCode(res)}): check the service principal`,
    );
  }
  let reply: Record<string, unknown>;
  try {
    reply = record(JSON.parse(await res.text()));
  } catch {
    reply = {};
  }
  const value = reply["access_token"];
  if (typeof value !== "string" || value === "") {
    throw new Error("Azure sign-in returned no access token");
  }
  const life = positiveNumber(reply["expires_in"]);
  return { value, expiresAt: life === null ? null : now + life * 1000 };
}

/**
 * `az`'s token, abandoned after `timeoutMs`. The spawn layer cannot kill the child, so a hung `az`
 * may linger, but the tool answers.
 */
async function azCliToken(azToken: () => Promise<unknown>, timeoutMs: number): Promise<Token> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(
        new Error(
          `az account get-access-token did not answer within ${String(Math.round(timeoutMs / 1000))} s`,
        ),
      );
    }, timeoutMs);
  });
  let raw: unknown;
  try {
    raw = await Promise.race([azToken(), timeout]);
  } finally {
    clearTimeout(timer);
  }
  const reply = record(raw);
  const value = reply["accessToken"];
  if (typeof value !== "string" || value === "") {
    throw new Error(
      "az account get-access-token returned no token; run az login, or set the service principal variables",
    );
  }
  // expires_on is epoch seconds; expiresOn is zone-less local time, so it is not trusted.
  const until = positiveNumber(reply["expires_on"]);
  return { value, expiresAt: until === null ? null : until * 1000 };
}

function retryAfter(res: Response): number | null {
  for (const h of RETRY_HEADERS) {
    const v = res.headers.get(h);
    if (v !== null && /^\d+$/.test(v.trim())) {
      const n = Number(v.trim());
      if (n > 0) return n;
    }
  }
  return null;
}

function parseBody(text: string): unknown {
  if (text.trim() === "") return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/** A client that signs every request; one token cache per client. */
export function armClient(deps: ArmDeps = {}): ArmCall {
  const fetchImpl: ArmFetch = deps.fetch ?? ((url, init) => fetch(url, init));
  const azToken = deps.azToken ?? defaultAzToken;
  const env = deps.env ?? (() => process.env);
  const now = deps.now ?? Date.now;
  let cached: Token | null = null;

  async function token(): Promise<string> {
    const t = now();
    if (cached !== null && cached.expiresAt !== null && t < cached.expiresAt - REFRESH_MARGIN_MS) {
      return cached.value;
    }
    const vars = env();
    const values = SP_VARS.map((k) => (vars[k] ?? "").trim());
    const missing = SP_VARS.filter((_, i) => values[i] === "");
    let fresh: Token;
    if (missing.length === 0) {
      fresh = await servicePrincipalToken(
        fetchImpl,
        values[0] ?? "",
        values[1] ?? "",
        values[2] ?? "",
        t,
      );
    } else if (missing.length < SP_VARS.length) {
      throw new Error(
        `the Azure service principal is incomplete: set ${missing.join(" and ")}, or unset all three to use az login`,
      );
    } else {
      fresh = await azCliToken(azToken, deps.tokenTimeoutMs ?? TOKEN_TIMEOUT_MS);
    }
    cached = fresh.expiresAt === null ? null : fresh;
    return fresh.value;
  }

  return async (method, path, query, body, opts) => {
    if (!path.startsWith("/") || path.startsWith("//")) {
      throw new Error(`Azure request path must start with a single /: ${path.slice(0, 80)}`);
    }
    const url = new URL(`${ARM_BASE}${path}`);
    if (url.origin !== ARM_BASE) {
      throw new Error("Azure request path would leave management.azure.com");
    }
    // Keys are the tool's own constants (`api-version`, `$top`, `$skiptoken`), sent with a literal
    // `$` as every Microsoft example does; a value, which may be the model's, is always encoded.
    url.search = Object.entries(query)
      .map(([k, v]) => {
        if (!QUERY_KEY_RE.test(k)) throw new Error(`Azure query key is not a plain name: ${k}`);
        return `${k}=${encodeURIComponent(v)}`;
      })
      .join("&");
    const headers: Record<string, string> = {
      Authorization: `Bearer ${await token()}`,
      ...opts?.headers,
    };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const res = await fetchImpl(url.toString(), {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: "manual",
      signal: timeoutSignal(opts?.timeoutMs ?? ARM_TIMEOUT_MS),
    });
    const prefix = `Azure ${method} ${path}`;
    if (res.status >= 300 && res.status < 400) {
      throw new ArmError(
        `${prefix}: the server answered with a redirect (${String(res.status)}); it was not followed${method === "GET" || method === "POST" ? "" : ", and the change may or may not have been applied"}`,
        res.status,
      );
    }
    const text = await res.text();
    if (!res.ok) {
      if (res.status === 401) cached = null;
      throw new ArmError(
        `${prefix} ${String(res.status)}: ${text.slice(0, SNIPPET_MAX)}`,
        res.status,
        res.status === 429 ? retryAfter(res) : null,
      );
    }
    return { status: res.status, body: parseBody(text) };
  };
}

/** The `$skiptoken` (any case) of a `nextLink`, or null. The link itself is never fetched. */
export function skipTokenOf(nextLink: unknown): string | null {
  if (typeof nextLink !== "string" || nextLink === "") return null;
  let url: URL;
  try {
    url = new URL(nextLink);
  } catch {
    return null;
  }
  for (const [k, v] of url.searchParams) {
    if (k.toLowerCase() === "$skiptoken" && v !== "") return v;
  }
  return null;
}
