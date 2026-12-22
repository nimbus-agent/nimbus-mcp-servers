import {
  createJsonGetter,
  createJsonSender,
  envAuthHeaders,
  type JsonFetch,
  requiredEnv,
} from "../../../shared/env-json-api.ts";
import { at, listOrEmpty } from "../../../shared/json-reply.ts";
import { fetchWithTimeout } from "../../../shared/mcp-tool-kit.ts";
import { asRecord } from "../../../shared/search-filter.ts";

const LABEL = "CloudHealth";
const REST_BASE = "https://chapi.cloudhealthtech.com";
const GRAPHQL_BASE = "https://apps.cloudhealthtech.com";
const KEY_ENV = "CLOUDHEALTH_API_KEY";

/** CloudHealth's documented limit on a whole REST URL. */
const MAX_URL = 4000;
const LOGIN_TIMEOUT_MS = 15_000;
/** A report over many accounts can take longer than a plain read. */
const READ_TIMEOUT_MS = 60_000;
/** An access token lives 15 minutes; it is replaced a minute early. */
const TOKEN_LIFE_MS = 14 * 60_000;

const LOGIN = "mutation Login($apiKey: String!) { loginAPI(apiKey: $apiKey) { accessToken } }";

type Data = Record<string, unknown>;
type Variables = Record<string, unknown>;

export interface CloudhealthClient {
  /** A REST GET. */
  readonly get: (path: string) => Promise<unknown>;
  /** A GraphQL query's `data`. */
  readonly query: (document: string, variables?: Variables) => Promise<Data>;
  /** A GraphQL mutation's `data`. */
  readonly mutate: (document: string, variables?: Variables) => Promise<Data>;
}

export interface CloudhealthClientDeps {
  readonly fetch?: JsonFetch | undefined;
  readonly now: () => number;
}

/** The status of an error the shared JSON clients threw, read from the anchored prefix only. */
function statusOf(err: unknown): number | undefined {
  if (!(err instanceof Error)) return undefined;
  const m = /^CloudHealth(?: POST \/graphql)? (\d{3}):/.exec(err.message);
  return m?.[1] === undefined ? undefined : Number(m[1]);
}

/** `fn`'s result, with a 404 rethrown as `missing`. */
export async function orNotFound<T>(fn: () => Promise<T>, missing: string): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (statusOf(err) === 404) throw new Error(missing);
    throw err;
  }
}

/** The messages of a reply that failed, or undefined: GraphQL reports a failure on a 200. */
function failure(reply: unknown): string | undefined {
  const errors = listOrEmpty(at(reply, ["errors"]));
  if (errors.length === 0) return undefined;
  const messages = errors.slice(0, 3).map((e) => {
    const message = at(e, ["message"]);
    return typeof message === "string" ? message.slice(0, 200) : "an error without a message";
  });
  return `${LABEL}: ${messages.join("; ")}`;
}

/**
 * The client. A read is cut off when CloudHealth stops answering; a mutation is not, since cutting
 * it off would hide whether it was applied. The global `fetch` is read per request, so a stub sees
 * each one.
 */
export function cloudhealthClient({ fetch, now }: CloudhealthClientDeps): CloudhealthClient {
  const within = (ms: number): JsonFetch =>
    fetch ?? ((url, init) => fetchWithTimeout(url, init, ms));

  /** One GraphQL POST. The shared sender refuses a redirect, so no credential follows one. */
  const post = (
    body: { readonly query: string; readonly variables: Variables },
    token: string | undefined,
    transport: JsonFetch | undefined,
  ): Promise<unknown> =>
    createJsonSender({
      base: GRAPHQL_BASE,
      label: LABEL,
      headers: () => ({
        Accept: "application/json",
        ...(token === undefined ? {} : { Authorization: `Bearer ${token}` }),
      }),
      ...(transport === undefined ? {} : { fetch: transport }),
    })("POST", "/graphql", body);

  /** Exchanges the key for a token. The reply is never quoted: it could echo the key. */
  const login = async (apiKey: string): Promise<string> => {
    let reply: unknown;
    try {
      reply = await post(
        { query: LOGIN, variables: { apiKey } },
        undefined,
        within(LOGIN_TIMEOUT_MS),
      );
    } catch (err) {
      const status = statusOf(err);
      const why = status === undefined ? "no readable reply" : `HTTP ${String(status)}`;
      throw new Error(`${LABEL} login failed (${why}); check ${KEY_ENV}`);
    }
    const token = at(reply, ["data", "loginAPI", "accessToken"]);
    if (typeof token !== "string" || token === "") {
      throw new Error(`${LABEL} login failed: the login reply held no access token`);
    }
    return token;
  };

  let session: { key: string; expiresAt: number; token: Promise<string> } | undefined;

  const run = async (
    document: string,
    variables: Variables,
    transport: JsonFetch | undefined,
  ): Promise<{ reply: unknown; failed: string | undefined }> => {
    const key = requiredEnv(KEY_ENV);
    if (session === undefined || session.key !== key || now() >= session.expiresAt) {
      session = { key, expiresAt: now() + TOKEN_LIFE_MS, token: login(key) };
    }
    const used = session;
    // Only its own session: a late failure must not drop the token a newer login got.
    const forget = () => {
      if (session === used) session = undefined;
    };
    try {
      const token = await used.token.catch((err: unknown) => {
        forget();
        throw err;
      });
      const reply = await post({ query: document, variables }, token, transport);
      const failed = failure(reply);
      // An expired token may be reported this way too; the next call then logs in again.
      if (failed !== undefined) forget();
      return { reply, failed };
    } catch (err) {
      if (statusOf(err) === 401) forget();
      throw err;
    }
  };

  const dataOf = (reply: unknown): Data => {
    const data = asRecord(at(reply, ["data"]));
    if (data === undefined) throw new Error(`${LABEL}'s GraphQL reply has no data`);
    return data;
  };

  return {
    get: createJsonGetter({
      base: REST_BASE,
      label: LABEL,
      headers: envAuthHeaders({ env: KEY_ENV }),
      fetch: within(READ_TIMEOUT_MS),
    }),
    query: async (document, variables = {}) => {
      const { reply, failed } = await run(document, variables, within(READ_TIMEOUT_MS));
      if (failed !== undefined) throw new Error(failed);
      return dataOf(reply);
    },
    mutate: async (document, variables = {}) => {
      const { reply, failed } = await run(document, variables, fetch);
      if (failed !== undefined) {
        throw new Error(`${failed}; the change may have been made, read it back before retrying`);
      }
      return dataOf(reply);
    },
  };
}

/** `path` with `params`, refused when the URL is longer than CloudHealth takes. */
export function withQuery(path: string, params: URLSearchParams): string {
  const query = `${path}?${params.toString()}`;
  if (REST_BASE.length + query.length > MAX_URL) {
    throw new Error("the query is too long for CloudHealth; use fewer or shorter filters");
  }
  return query;
}
