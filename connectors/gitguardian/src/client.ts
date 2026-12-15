/**
 * client — the one guarded GET GitGuardian's tools go through.
 *
 * Deliberately not `createJsonGetter`: that turns `requireSecureBase` off and quotes up to 400
 * characters of an error body, and a GitGuardian error body can echo request content. Here a non-2xx
 * body is cancelled unread and the error carries the status only; a 2xx body that does not parse, or
 * parses to the wrong top-level type, is "malformed response" without quoting a byte of it.
 */

import { envAuthHeaders, optionalBaseUrl } from "../../../shared/env-json-api.ts";
import { guardedFetch } from "../../../shared/guarded-fetch.ts";

const LABEL = "GitGuardian";
const URL_VAR = "GITGUARDIAN_API_URL";
const DEFAULT_BASE = "https://api.gitguardian.com/v1";

const authHeaders = envAuthHeaders({ env: "GITGUARDIAN_API_KEY", scheme: "Token" });

type Plain = Record<string, unknown>;

function isPlainObject(v: unknown): v is Plain {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * The configured base, validated. A `?` or `#` anywhere in the raw text is refused (a bare
 * `https://h/v1?` parses with an empty `search`, so the parsed fields alone would let it through),
 * and so is a value that is not a URL. The message names the variable, never the value.
 */
function resolveBase(): { text: string; url: URL } {
  const text = optionalBaseUrl(URL_VAR, DEFAULT_BASE);
  if (text.includes("?") || text.includes("#")) {
    throw new Error(`${URL_VAR} must not contain a query or fragment`);
  }
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Error(`${URL_VAR} is not a valid URL`);
  }
  // First layer: refused here, naming the variable, before guardedFetch (its own check stays as the second).
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopback(url.hostname))) {
    throw new Error(`${URL_VAR} must be an https URL (plain http only to a loopback host)`);
  }
  return { text, url };
}

function isLoopback(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
}

/** Splits `s` on `sep`, but not inside `<...>` or a quoted string (RFC 8288 entries and params). */
function splitOutside(s: string, sep: string): string[] {
  const parts: string[] = [];
  let current = "";
  let inAngle = false;
  let inQuote = false;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s.charAt(i);
    if (ch === sep && !inAngle && !inQuote) {
      parts.push(current);
      current = "";
      continue;
    }
    if (ch === "\\" && inQuote && i + 1 < s.length) {
      // A quoted-pair (RFC 7230): the next character is data, so an escaped quote does not close.
      current += ch + s.charAt(i + 1);
      i += 1;
      continue;
    }
    if (ch === '"' && !inAngle) inQuote = !inQuote;
    else if (ch === "<" && !inQuote) inAngle = true;
    else if (ch === ">" && !inQuote) inAngle = false;
    current += ch;
  }
  parts.push(current);
  return parts;
}

function unquote(v: string): string {
  return v.length >= 2 && v.startsWith('"') && v.endsWith('"') ? v.slice(1, -1) : v;
}

/** The target of the first entry whose `rel` includes `next`, or null. */
function nextTarget(link: string): string | null {
  for (const entry of splitOutside(link, ",")) {
    const trimmed = entry.trim();
    if (!trimmed.startsWith("<")) continue;
    const end = trimmed.indexOf(">");
    if (end < 0) continue;
    for (const param of splitOutside(trimmed.slice(end + 1), ";")) {
      const eq = param.indexOf("=");
      if (eq < 0 || param.slice(0, eq).trim().toLowerCase() !== "rel") continue;
      const rels = unquote(param.slice(eq + 1).trim())
        .toLowerCase()
        .split(/\s+/);
      if (rels.includes("next")) return trimmed.slice(1, end);
    }
  }
  return null;
}

/**
 * The cursor value of the `rel="next"` link, or null. The link itself is never fetched: only its
 * `cursor` query value is returned, and only when its host and port equal the base's and its scheme
 * is the base's or, for an https base, http (GitGuardian's own example advertises http on its https
 * host).
 */
export function parseNextCursor(link: string | null, base: URL): string | null {
  if (link === null) return null;
  const target = nextTarget(link);
  if (target === null) return null;
  let next: URL;
  try {
    next = new URL(target, base);
  } catch {
    return null;
  }
  const schemeOk =
    next.protocol === base.protocol || (base.protocol === "https:" && next.protocol === "http:");
  if (!schemeOk || next.hostname !== base.hostname || next.port !== base.port) return null;
  const cursor = next.searchParams.get("cursor");
  return cursor === null || cursor === "" ? null : cursor;
}

/** A non-2xx answer. The message carries the status (and what it means for a write), never the body. */
export class GitguardianHttpError extends Error {
  readonly status: number;

  constructor(status: number, tail = "") {
    super(`${LABEL} ${String(status)}${tail}`);
    this.name = "GitguardianHttpError";
    this.status = status;
  }
}

/** The refusal text when the configured base cannot be used (the same check every request makes), or undefined. */
export function baseRefusal(): string | undefined {
  try {
    resolveBase();
    return undefined;
  } catch (err) {
    return err instanceof Error ? err.message : `${URL_VAR} is not usable`;
  }
}

/** What a status means for the caller, by status; it is appended to the error message. */
type Meanings = Readonly<Partial<Record<number, string>>>;

/** Cancels the body unread and throws; only the status and `meanings` reach the message. */
function failure(res: Response, meanings: Meanings): never {
  res.body?.cancel().catch(() => {});
  if (res.status === 429) throw new GitguardianHttpError(res.status, " rate limited");
  const meaning = meanings[res.status];
  throw new GitguardianHttpError(res.status, meaning === undefined ? "" : `: ${meaning}`);
}

async function get(
  path: string,
  query: URLSearchParams,
  meanings: Meanings = {},
): Promise<{ text: string; link: string | null; base: URL }> {
  const base = resolveBase();
  const res = await guardedFetch(
    LABEL,
    `${base.text}${path}?${query.toString()}`,
    { headers: authHeaders() },
    { requireSecureBase: true },
  );
  if (!res.ok) failure(res, meanings);
  return { text: await res.text(), link: res.headers.get("link"), base: base.url };
}

function malformed(applied = false): Error {
  return new Error(
    `${LABEL}: malformed response${applied ? " (the change may have been applied)" : ""}`,
  );
}

function parseJson(text: string, applied = false): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw malformed(applied);
  }
}

/** A list endpoint: an array of plain objects, and the cursor of the next page. */
export async function getList(
  path: string,
  query: URLSearchParams,
): Promise<{ rows: Plain[]; nextCursor: string | null }> {
  const { text, link, base } = await get(path, query);
  const body = parseJson(text);
  if (!Array.isArray(body) || !body.every(isPlainObject)) throw malformed();
  return { rows: body, nextCursor: parseNextCursor(link, base) };
}

/** A single-object endpoint: one plain object. */
export async function getObject(
  path: string,
  query: URLSearchParams,
  meanings: Meanings = {},
): Promise<Plain> {
  const { text } = await get(path, query, meanings);
  const body = parseJson(text);
  if (!isPlainObject(body)) throw malformed();
  return body;
}

const WRITE_MEANINGS: Meanings = {
  403: "the API key needs the incidents:write scope",
  409: "incident is not in a state that allows this",
};

/**
 * `POST <path>` through the same guarded transport as the reads: the base is validated by
 * `resolveBase()`, https (or loopback http) only, and a redirect on the POST is refused, never
 * followed. A `Plain` body is sent as JSON with its Content-Type; `null` sends no body and no
 * Content-Type. A non-2xx answer throws {@link GitguardianHttpError} with the body cancelled
 * unread; a 2xx that is not a plain object is "malformed response" (with `applied`, it adds that the change may have been applied).
 */
export async function postObject(
  path: string,
  body: Plain | null,
  opts: { readonly applied?: boolean } = {},
): Promise<Plain> {
  const base = resolveBase();
  const res = await guardedFetch(
    LABEL,
    `${base.text}${path}`,
    {
      method: "POST",
      headers:
        body === null ? authHeaders() : { ...authHeaders(), "Content-Type": "application/json" },
      ...(body === null ? {} : { body: JSON.stringify(body) }),
    },
    { requireSecureBase: true },
  );
  if (!res.ok) failure(res, WRITE_MEANINGS);
  const applied = opts.applied === true;
  const parsed = parseJson(await res.text(), applied);
  if (!isPlainObject(parsed)) throw malformed(applied);
  return parsed;
}
