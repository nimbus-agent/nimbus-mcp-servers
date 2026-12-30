/**
 * The Google REST transport of the gcp cost tools: a `cloud-platform` token, and one HTTPS request
 * per call to an allow-listed Google host (Billing Budget, Recommender, BigQuery).
 *
 * The token (owner, 2026-12-21: REST rather than gcloud, which ignores GOOGLE_APPLICATION_CREDENTIALS
 * for its own sign-in). With GOOGLE_APPLICATION_CREDENTIALS set, the file it names is read, at most
 * 64 KiB: a `service_account` key signs an RS256 JWT with WebCrypto and exchanges it at
 * oauth2.googleapis.com (https://developers.google.com/identity/protocols/oauth2/service-account);
 * an `authorized_user` file refreshes its refresh token there. Any other type is refused, and so is a
 * file that names another token host or universe, so a crafted file cannot send a signed assertion
 * or a refresh token elsewhere. Unset, `gcloud config config-helper` is asked (no caller value in
 * argv). A token is kept in memory until 60 s before it expires and dropped on a 401. No key, path,
 * assertion or token appears in a result, an error or a log: a key-file failure is rethrown as a
 * fresh error naming the variable, never the system's message, which would quote the path.
 *
 * The request. Every method is sent with `redirect: "manual"` and a 3xx is refused, so the bearer
 * never reaches a host a reply names. The path is the tool's own; it is checked for its service's
 * prefix and for `//`, `?`, `#` and dot segments, and again after the URL is built. Every query
 * value is encoded, so a model-chosen page token cannot add a parameter.
 */
import { open } from "node:fs/promises";
import { gcloudEnv } from "../../../shared/cli-json-kit.ts";
import {
  type BearerToken,
  bearerTokenCache,
  oauthErrorCode,
  parseJsonBody,
  strictQuery,
  withDeadline,
} from "../../../shared/cloud-rest.ts";
import { asObj } from "../../../shared/json-reply.ts";
import { runCliJsonThrowing } from "../../../shared/run-cli-json.ts";
import { orMayHaveApplied } from "../../../shared/send-change.ts";

export type GoogleService = "billingbudgets" | "recommender" | "bigquery";
export type GoogleMethod = "GET" | "POST" | "PATCH" | "DELETE";
export type GoogleFetch = (url: string, init: RequestInit) => Promise<Response>;

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const SCOPE = "https://www.googleapis.com/auth/cloud-platform";
const KEY_FILE = "the key file GOOGLE_APPLICATION_CREDENTIALS names";
const KEY_FILE_MAX = 65_536;
const TOKEN_TIMEOUT_MS = 60_000;
const REQUEST_TIMEOUT_MS = 30_000;
const SNIPPET_MAX = 400;
const QUERY_KEY_RE = /^[A-Za-z][A-Za-z0-9]*$/;
const ZONED_TIME_RE = /(?:Z|[+-]\d{2}:\d{2})$/;
const PREFIX: Readonly<Record<GoogleService, string>> = {
  billingbudgets: "/v1/",
  recommender: "/v1/",
  bigquery: "/bigquery/v2/",
};

/** A non-2xx (or refused) Google answer. */
export class GoogleApiError extends Error {
  readonly status: number;
  /** The first `error.errors[].reason`, else `error.status` (ABORTED, RESOURCE_EXHAUSTED, ...). */
  readonly reason: string | null;
  readonly retryAfterSeconds: number | null;
  constructor(
    message: string,
    status: number,
    reason: string | null,
    retryAfterSeconds: number | null,
  ) {
    super(message);
    this.name = "GoogleApiError";
    this.status = status;
    this.reason = reason;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export interface GoogleDeps {
  readonly fetch?: GoogleFetch;
  /** `gcloud config config-helper --format=json`'s reply; replaced by a test. */
  readonly gcloudToken?: () => Promise<unknown>;
  /** Read at call time, so a test (or a changed environment) is seen on the next call. */
  readonly env?: () => Record<string, string | undefined>;
  /** The key file's text, at most 64 KiB + 1 byte of it; replaced by a test. */
  readonly readFile?: (path: string) => Promise<string>;
  readonly now?: () => number;
  /** How long the gcloud step may take; default 60 s, as for the token host. */
  readonly tokenTimeoutMs?: number;
}

export interface GoogleReply {
  readonly status: number;
  /** The parsed JSON body; null for an empty or non-JSON body. */
  readonly body: unknown;
}

export type GoogleCall = (
  service: GoogleService,
  method: GoogleMethod,
  path: string,
  query: Record<string, string>,
  body?: unknown,
  opts?: {
    readonly timeoutMs?: number;
    /** A POST that reads (a BigQuery query). Every other request but a GET is a write. */
    readonly read?: boolean;
  },
) => Promise<GoogleReply>;

function text(v: unknown): string {
  return typeof v === "string" ? v : "";
}

/** At most `KEY_FILE_MAX + 1` bytes, so an endless file (`/dev/zero`) cannot hang or exhaust it. */
async function readBounded(path: string): Promise<string> {
  const handle = await open(path, "r");
  try {
    const buf = new Uint8Array(KEY_FILE_MAX + 1);
    const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
    return new TextDecoder().decode(buf.subarray(0, bytesRead));
  } finally {
    await handle.close();
  }
}

function defaultGcloudToken(): Promise<unknown> {
  return runCliJsonThrowing(["gcloud", "config", "config-helper", "--format=json"], gcloudEnv());
}

function base64url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCodePoint(b);
  // btoa writes "=" only as trailing padding, which base64url leaves out.
  return btoa(bin).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);

/** The DER bytes of a PKCS#8 PEM key, or null when it is not one. */
function pkcs8Der(pem: string): Uint8Array | null {
  const m = /^-----BEGIN PRIVATE KEY-----([A-Za-z0-9+/=\s]+)-----END PRIVATE KEY-----\s*$/.exec(
    pem.trim(),
  );
  if (m === null) return null;
  try {
    return Uint8Array.from(atob((m[1] ?? "").replace(/\s+/g, "")), (c) => c.codePointAt(0) ?? 0);
  } catch {
    return null;
  }
}

async function signedAssertion(key: Record<string, unknown>, nowMs: number): Promise<string> {
  const email = text(key["client_email"]);
  const der = pkcs8Der(text(key["private_key"]));
  if (email === "") throw new Error(`${KEY_FILE} has no client_email`);
  if (der === null) throw new Error(`the private key in ${KEY_FILE} is not a PKCS#8 PEM key`);
  let signingKey: CryptoKey;
  try {
    signingKey = await crypto.subtle.importKey(
      "pkcs8",
      der.buffer as ArrayBuffer,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["sign"],
    );
  } catch {
    throw new Error(`the private key in ${KEY_FILE} could not be loaded as an RSA key`);
  }
  const kid = text(key["private_key_id"]);
  const header = { alg: "RS256", typ: "JWT", ...(kid === "" ? {} : { kid }) };
  const iat = Math.floor(nowMs / 1000);
  const claims = { iss: email, scope: SCOPE, aud: TOKEN_URL, iat, exp: iat + 3600 };
  const unsigned = `${base64url(utf8(JSON.stringify(header)))}.${base64url(utf8(JSON.stringify(claims)))}`;
  let sig: ArrayBuffer;
  try {
    sig = await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      signingKey,
      utf8(unsigned).buffer as ArrayBuffer,
    );
  } catch {
    throw new Error(`the private key in ${KEY_FILE} could not sign the token request`);
  }
  return `${unsigned}.${base64url(new Uint8Array(sig))}`;
}

async function exchange(
  fetchImpl: GoogleFetch,
  form: Record<string, string>,
  nowMs: number,
): Promise<BearerToken> {
  const res = await fetchImpl(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form).toString(),
    redirect: "manual",
    signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
  });
  if (res.status >= 300 && res.status < 400) {
    throw new Error(
      `Google sign-in answered with a redirect (${String(res.status)}); it was not followed, so the credential was not sent again`,
    );
  }
  if (!res.ok) {
    throw new Error(
      `Google sign-in failed (${String(res.status)}${await oauthErrorCode(res)}): check ${KEY_FILE}`,
    );
  }
  let reply: Record<string, unknown>;
  try {
    reply = asObj(JSON.parse(await res.text()));
  } catch {
    reply = {};
  }
  const value = reply["access_token"];
  if (typeof value !== "string" || value === "")
    throw new Error("Google sign-in returned no access token");
  const life = reply["expires_in"];
  return {
    value,
    expiresAt:
      typeof life === "number" && Number.isFinite(life) && life > 0 ? nowMs + life * 1000 : null,
  };
}

/** The token from a key file; every failure about the file itself names the variable, not the file. */
async function keyFileToken(
  fetchImpl: GoogleFetch,
  readFile: (path: string) => Promise<string>,
  path: string,
  nowMs: number,
): Promise<BearerToken> {
  let raw: string;
  try {
    raw = await readFile(path);
  } catch {
    throw new Error(`could not read ${KEY_FILE}`);
  }
  if (raw.length > KEY_FILE_MAX) throw new Error(`${KEY_FILE} is larger than 64 KiB`);
  let key: Record<string, unknown>;
  try {
    key = asObj(JSON.parse(raw));
  } catch {
    throw new Error(`${KEY_FILE} is not JSON`);
  }
  const tokenUri = key["token_uri"];
  if (tokenUri !== undefined && tokenUri !== TOKEN_URL) {
    throw new Error(
      `${KEY_FILE} sends its token request to another host (token_uri); only ${TOKEN_URL} is used`,
    );
  }
  const universe = key["universe_domain"];
  if (universe !== undefined && universe !== "googleapis.com") {
    throw new Error(`${KEY_FILE} names a universe_domain other than googleapis.com`);
  }
  const type = text(key["type"]);
  if (type === "service_account") {
    return exchange(
      fetchImpl,
      {
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion: await signedAssertion(key, nowMs),
      },
      nowMs,
    );
  }
  if (type === "authorized_user") {
    const fields = ["client_id", "client_secret", "refresh_token"].map((f) => text(key[f]));
    if (fields.includes("")) {
      throw new Error(
        `${KEY_FILE} is an authorized_user file without client_id, client_secret or refresh_token`,
      );
    }
    const [clientId = "", clientSecret = "", refreshToken = ""] = fields;
    return exchange(
      fetchImpl,
      {
        grant_type: "refresh_token",
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refreshToken,
      },
      nowMs,
    );
  }
  const shown = /^[a-z_]{1,40}$/.test(type) ? type : "an unknown type";
  throw new Error(
    `${KEY_FILE} is ${shown}, which is not supported: use a service account key, or unset it to use gcloud`,
  );
}

async function gcloudCliToken(
  gcloudToken: () => Promise<unknown>,
  timeoutMs: number,
): Promise<BearerToken> {
  const raw = await withDeadline(
    gcloudToken,
    timeoutMs,
    `gcloud config config-helper did not answer within ${String(Math.round(timeoutMs / 1000))} s`,
  );
  const credential = asObj(asObj(raw)["credential"]);
  const value = credential["access_token"];
  if (typeof value !== "string" || value === "") {
    throw new Error(
      "gcloud gave no access token; run gcloud auth login, or set GOOGLE_APPLICATION_CREDENTIALS to a service account key",
    );
  }
  // A zone-less expiry would be read as local time, so it is not trusted.
  const expiry = credential["token_expiry"];
  const at =
    typeof expiry === "string" && ZONED_TIME_RE.test(expiry) ? Date.parse(expiry) : Number.NaN;
  return { value, expiresAt: Number.isFinite(at) ? at : null };
}

/** The request path, refused unless it is the service's own, with no way out of it. */
function checkedUrl(service: GoogleService, path: string): URL {
  const prefix = PREFIX[service];
  const segments = path.split("/");
  if (
    !path.startsWith(prefix) ||
    path.includes("//") ||
    path.includes("?") ||
    path.includes("#") ||
    // An encoded dot segment (%2e%2e) is resolved by the URL parser; no tool path holds a %.
    path.includes("%") ||
    segments.some((s) => s === "." || s === "..")
  ) {
    throw new Error(`Google ${service} request path is not one of its own: ${path.slice(0, 80)}`);
  }
  const base = `https://${service}.googleapis.com`;
  const url = new URL(`${base}${path}`);
  if (url.origin !== base || !url.pathname.startsWith(prefix)) {
    throw new Error(`Google ${service} request path would leave ${base}`);
  }
  return url;
}

function errorFacts(body: string): { reason: string | null } {
  try {
    const e = asObj(asObj(JSON.parse(body))["error"]);
    const first = Array.isArray(e["errors"]) ? asObj(e["errors"][0])["reason"] : undefined;
    if (typeof first === "string" && first !== "") return { reason: first };
    return { reason: typeof e["status"] === "string" ? e["status"] : null };
  } catch {
    return { reason: null };
  }
}

function retryAfter(res: Response): number | null {
  const v = res.headers.get("retry-after")?.trim() ?? "";
  if (!/^\d+$/.test(v)) return null;
  const n = Number(v);
  return n > 0 ? n : null;
}

function isRedirect(status: number): boolean {
  return status >= 300 && status < 400;
}

/** A client that signs every request; one token cache per client. */
export function googleClient(deps: GoogleDeps = {}): GoogleCall {
  const fetchImpl: GoogleFetch = deps.fetch ?? ((url, init) => fetch(url, init));
  const gcloudToken = deps.gcloudToken ?? defaultGcloudToken;
  const env = deps.env ?? (() => process.env);
  const readFile = deps.readFile ?? readBounded;
  const now = deps.now ?? Date.now;

  async function obtain(t: number): Promise<BearerToken> {
    const path = (env()["GOOGLE_APPLICATION_CREDENTIALS"] ?? "").trim();
    return path === ""
      ? gcloudCliToken(gcloudToken, deps.tokenTimeoutMs ?? TOKEN_TIMEOUT_MS)
      : keyFileToken(fetchImpl, readFile, path, t);
  }

  const bearer = bearerTokenCache(now, obtain);

  return async (service, method, path, query, body, opts) => {
    const url = checkedUrl(service, path);
    url.search = strictQuery(query, QUERY_KEY_RE, "Google");
    const headers: Record<string, string> = { Authorization: `Bearer ${await bearer.token()}` };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const send = async () => {
      const answer = await fetchImpl(url.toString(), {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: "manual",
        signal: AbortSignal.timeout(opts?.timeoutMs ?? REQUEST_TIMEOUT_MS),
      });
      // Under the same limit: a body that stalls is a timeout too.
      return { res: answer, replyText: isRedirect(answer.status) ? "" : await answer.text() };
    };
    const prefix = `Google ${service} ${method} ${path}`;
    const isRead = method === "GET" || opts?.read === true;
    const { res, replyText } = await (isRead ? send() : orMayHaveApplied(prefix, send));
    if (isRedirect(res.status)) {
      throw new GoogleApiError(
        `${prefix}: the server answered with a redirect (${String(res.status)}); it was not followed${isRead ? "" : ", and the change may or may not have been applied"}`,
        res.status,
        null,
        null,
      );
    }
    if (!res.ok) {
      if (res.status === 401) bearer.drop();
      throw new GoogleApiError(
        `${prefix} ${String(res.status)}: ${replyText.slice(0, SNIPPET_MAX)}`,
        res.status,
        errorFacts(replyText).reason,
        res.status === 429 ? retryAfter(res) : null,
      );
    }
    return { status: res.status, body: parseJsonBody(replyText) };
  };
}
