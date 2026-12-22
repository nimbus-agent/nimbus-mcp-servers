import { strictNumber } from "../../../shared/cost-kit.ts";
import {
  DEFAULT_SNIPPET_MAX,
  type JsonFetch,
  optionalEnv,
  requiredEnv,
} from "../../../shared/env-json-api.ts";
import { guardedFetch } from "../../../shared/guarded-fetch.ts";
import { at } from "../../../shared/json-reply.ts";

const LABEL = "Flexera";
const TOKEN_ENV = "FLEXERA_REFRESH_TOKEN";
const ORG_ENV = "FLEXERA_ORG_ID";
const REGION_ENV = "FLEXERA_REGION";

interface Hosts {
  readonly login: string;
  /** Cloud Cost Optimization: cost, anomalies, billing centers and recommendations. */
  readonly optima: string;
  /** Flexera One: budgets. */
  readonly one: string;
}

/** Fixed hosts per region: no variable or argument can send the token anywhere else. */
const REGIONS: ReadonlyMap<string, Hosts> = new Map([
  [
    "us",
    {
      login: "https://login.flexera.com",
      optima: "https://api.optima.flexeraeng.com",
      one: "https://api.flexera.com",
    },
  ],
  [
    "eu",
    {
      login: "https://login.flexera.eu",
      optima: "https://api.optima-eu.flexeraeng.com",
      one: "https://api.flexera.eu",
    },
  ],
  [
    "au",
    {
      login: "https://login.flexera.au",
      optima: "https://api.optima-apac.flexeraeng.com",
      one: "https://api.flexera.au",
    },
  ],
]);

const SERVICES = {
  "bill-analysis": { host: "optima", prefix: "/bill-analysis" },
  analytics: { host: "optima", prefix: "/analytics" },
  recommendations: { host: "optima", prefix: "/recommendations" },
  "finops-analytics": { host: "one", prefix: "/finops-analytics/v1" },
} as const;

const LOGIN_TIMEOUT_MS = 15_000;
/** A cost query over a large organization can take longer than a plain read. */
const READ_TIMEOUT_MS = 60_000;
const DEFAULT_TOKEN_SECONDS = 3600;
/** A token is replaced a minute early. */
const TOKEN_MARGIN_MS = 60_000;

const UNSURE = "the change may have been made, read it back before retrying";

interface Target {
  readonly service: keyof typeof SERVICES;
  /** What follows `/orgs/<org>`: the caller encodes every value in it. */
  readonly path: string;
}

export interface ReadRequest extends Target {
  readonly version?: "0.1" | "1.0";
  /** Sends a POST: Flexera takes its cost queries that way. */
  readonly body?: unknown;
}

export interface WriteRequest extends Target {
  readonly method: "POST" | "PUT" | "DELETE";
  readonly body?: unknown;
}

export interface FlexeraReply {
  readonly status: number;
  readonly data: unknown;
}

export interface FlexeraClient {
  readonly read: (request: ReadRequest) => Promise<FlexeraReply>;
  readonly write: (request: WriteRequest) => Promise<FlexeraReply>;
}

export interface FlexeraClientDeps {
  readonly fetch?: JsonFetch | undefined;
  readonly now: () => number;
}

/** A reply Flexera refused a request with. */
export class FlexeraHttpError extends Error {
  readonly status: number;

  constructor(status: number, body: string) {
    super(`${LABEL} ${String(status)}: ${body.slice(0, DEFAULT_SNIPPET_MAX)}`);
    this.status = status;
  }
}

/** `fn`'s result, with a 404 rethrown as `missing`. */
export async function orNotFound<T>(fn: () => Promise<T>, missing: string): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof FlexeraHttpError && err.status === 404) throw new Error(missing);
    throw err;
  }
}

/** The organization every request names (`FLEXERA_ORG_ID`), read at call time. */
export function flexeraOrg(): string {
  const org = requiredEnv(ORG_ENV);
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(org)) {
    throw new Error(`${ORG_ENV} must be an organization id: letters, digits, '_' and '-' only`);
  }
  return org;
}

function hostsOf(region: string): Hosts {
  const hosts = REGIONS.get(region);
  if (hosts === undefined) throw new Error(`${REGION_ENV} must be us, eu or au`);
  return hosts;
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

interface Session {
  readonly key: string;
  readonly token: Promise<string>;
  expiresAt: number;
}

/**
 * The client. A read is cut off when Flexera stops answering; a change is not, since cutting it off
 * would hide whether it was applied. The global `fetch` is read per request, so a stub sees each one.
 */
export function flexeraClient({ fetch: injected, now }: FlexeraClientDeps): FlexeraClient {
  // The signal also ends a body that stalls, which `fetchWithTimeout` does not: its timer stops when
  // the headers arrive.
  const within = (ms: number): JsonFetch =>
    injected ?? ((url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(ms) }));
  const unlimited: JsonFetch = injected ?? ((url, init) => fetch(url, init));

  /** The login's status and reply. The reply is never quoted: it could echo the token. */
  const exchange = async (login: string, refreshToken: string) => {
    try {
      const res = await guardedFetch(
        LABEL,
        `${login}/oidc/token`,
        {
          method: "POST",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/x-www-form-urlencoded",
          },
          body: new URLSearchParams({
            grant_type: "refresh_token",
            refresh_token: refreshToken,
          }).toString(),
        },
        { fetch: within(LOGIN_TIMEOUT_MS), read: true },
      );
      return { ok: res.ok, status: res.status, reply: parsed(await res.text()) };
    } catch {
      throw new Error(`${LABEL} login failed (no usable reply); check ${TOKEN_ENV}`);
    }
  };

  let session: Session | undefined;

  const newSession = (hosts: Hosts, key: string, refreshToken: string): Session => {
    const login = async (): Promise<string> => {
      const { ok, status, reply } = await exchange(hosts.login, refreshToken);
      if (!ok) {
        throw new Error(
          `${LABEL} login failed (HTTP ${String(status)}); check ${TOKEN_ENV} and ${REGION_ENV}`,
        );
      }
      const token = at(reply, ["access_token"]);
      if (typeof token !== "string" || token === "") {
        throw new Error(`${LABEL}'s login reply held no access token; check ${TOKEN_ENV}`);
      }
      // The documentation shows the number inside quotes.
      const seconds = strictNumber(at(reply, ["expires_in"])) ?? 0;
      const life = (seconds > 0 ? seconds : DEFAULT_TOKEN_SECONDS) * 1000;
      made.expiresAt = now() + life - TOKEN_MARGIN_MS;
      return token;
    };
    // Until the reply says how long the token lives, calls made meanwhile share this login.
    const made: Session = {
      key,
      expiresAt: Number.POSITIVE_INFINITY,
      token: Promise.resolve().then(login),
    };
    return made;
  };

  const send = async (
    target: Target,
    init: { method: string; version: string; body?: unknown; isWrite: boolean },
  ): Promise<{ status: number; text: string }> => {
    const refreshToken = requiredEnv(TOKEN_ENV);
    const org = flexeraOrg();
    const region = optionalEnv(REGION_ENV, "us");
    const hosts = hostsOf(region);
    const key = `${region} ${refreshToken}`;
    if (session?.key !== key || now() >= session.expiresAt) {
      session = newSession(hosts, key, refreshToken);
    }
    const used = session;
    // Only its own session: a late failure must not drop the token a newer login got.
    const forget = () => {
      if (session === used) session = undefined;
    };
    const token = await used.token.catch((err: unknown) => {
      forget();
      throw err;
    });
    const { host, prefix } = SERVICES[target.service];
    // From here on the request is sent, so a change that fails may still have been applied.
    const unsure = (err: unknown): Error => {
      const message = err instanceof Error ? err.message : String(err);
      return new Error(init.isWrite ? `${message}; ${UNSURE}` : message);
    };
    let status: number;
    let text: string;
    try {
      const res = await guardedFetch(
        LABEL,
        `${hosts[host]}${prefix}/orgs/${encodeURIComponent(org)}${target.path}`,
        {
          method: init.method,
          headers: {
            Accept: "application/json",
            Authorization: `Bearer ${token}`,
            "Api-Version": init.version,
            ...(init.body === undefined ? {} : { "Content-Type": "application/json" }),
          },
          ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
        },
        { fetch: init.isWrite ? unlimited : within(READ_TIMEOUT_MS), read: !init.isWrite },
      );
      status = res.status;
      text = await res.text();
    } catch (err) {
      throw unsure(err);
    }
    if (status === 401) forget();
    if (status < 200 || status >= 300) {
      // A reply can echo the request it refused, and nothing downstream knows this token.
      const refused = new FlexeraHttpError(status, text.replaceAll(token, "[redacted]"));
      throw init.isWrite && status >= 500 ? unsure(refused) : refused;
    }
    return { status, text };
  };

  return {
    read: async ({ service, path, body, version = "1.0" }) => {
      const method = body === undefined ? "GET" : "POST";
      const { status, text } = await send(
        { service, path },
        { method, version, body, isWrite: false },
      );
      const data = parsed(text);
      if (data === undefined) throw new Error(`${LABEL}'s reply is not JSON`);
      return { status, data };
    },
    write: async ({ service, path, method, body }) => {
      const { status, text } = await send(
        { service, path },
        { method, version: "1.0", body, isWrite: true },
      );
      return { status, data: parsed(text) };
    },
  };
}
