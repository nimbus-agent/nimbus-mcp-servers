/**
 * What a connector that calls a cloud REST API with its own bearer token needs around the request:
 * the in-memory token cache, a deadline for a token source that may hang, strict query encoding,
 * and lenient readers for a reply. The Azure ARM and Google API transports both use it.
 */

/** A token is replaced this long before it expires. */
const REFRESH_MARGIN_MS = 60_000;
const OAUTH_CODE_RE = /^[A-Za-z0-9_.-]{1,64}$/;

export interface BearerToken {
  readonly value: string;
  /** Epoch ms; null: use for this call only. */
  readonly expiresAt: number | null;
}

export interface BearerTokenCache {
  /** The cached token, or a new one from `obtain`, which is given the time of this call. */
  readonly token: () => Promise<string>;
  /** Forget the token, as after a 401. */
  readonly drop: () => void;
}

export function bearerTokenCache(
  now: () => number,
  obtain: (nowMs: number) => Promise<BearerToken>,
): BearerTokenCache {
  let cached: BearerToken | null = null;
  return {
    token: async () => {
      const t = now();
      if (
        cached !== null &&
        cached.expiresAt !== null &&
        t < cached.expiresAt - REFRESH_MARGIN_MS
      ) {
        return cached.value;
      }
      const fresh = await obtain(t);
      cached = fresh.expiresAt === null ? null : fresh;
      return fresh.value;
    },
    drop: () => {
      cached = null;
    },
  };
}

/**
 * `run`'s answer, abandoned after `timeoutMs` with `message`. The work itself is not cancelled: a
 * hung CLI may linger, but the caller answers.
 */
export async function withDeadline<T>(
  run: () => Promise<T>,
  timeoutMs: number,
  message: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(message));
    }, timeoutMs);
  });
  try {
    return await Promise.race([run(), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** `v` as a plain object; anything else (an array and null included) as an empty one. */
export function jsonRecord(v: unknown): Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}

/** A reply body as JSON; null for an empty or non-JSON body. */
export function parseJsonBody(body: string): unknown {
  if (body.trim() === "") return null;
  try {
    return JSON.parse(body) as unknown;
  } catch {
    return null;
  }
}

/**
 * A sign-in failure's OAuth `error` code with a leading space, or nothing. Only a plain code is
 * quoted: the rest of the reply may echo what was sent.
 */
export async function oauthErrorCode(res: Response): Promise<string> {
  try {
    const code = jsonRecord(JSON.parse(await res.text()))["error"];
    return typeof code === "string" && OAUTH_CODE_RE.test(code) ? ` ${code}` : "";
  } catch {
    return "";
  }
}

/**
 * A query string: each key must match `keyPattern` and is sent as written (a `$` stays literal);
 * each value is encoded, so a value chosen by a model cannot add a parameter.
 */
export function strictQuery(
  query: Readonly<Record<string, string>>,
  keyPattern: RegExp,
  api: string,
): string {
  return Object.entries(query)
    .map(([k, v]) => {
      if (!keyPattern.test(k)) throw new Error(`${api} query key is not a plain name: ${k}`);
      return `${k}=${encodeURIComponent(v)}`;
    })
    .join("&");
}
