import { z } from "zod";
import {
  createJsonGetter,
  createJsonSender,
  type JsonApiConfig,
  type JsonFetch,
  optionalEnv,
} from "../../../shared/env-json-api.ts";
import { fetchWithTimeout } from "../../../shared/mcp-tool-kit.ts";
import { asRecord } from "../../../shared/search-filter.ts";

const LABEL = "Datadog";

const GET_TIMEOUT_MS = 15_000;
/** A cost query over months of data can take longer than a plain read. */
const QUERY_TIMEOUT_MS = 60_000;

/** Both keys or neither: one alone authenticates nothing, so the refusal names the pair. */
function headers(): Record<string, string> {
  const ak = process.env["DD_API_KEY"]?.trim();
  const app = process.env["DD_APP_KEY"]?.trim();
  if (ak === undefined || ak === "" || app === undefined || app === "") {
    throw new Error("DD_API_KEY and DD_APP_KEY must be set");
  }
  return {
    "DD-API-KEY": ak,
    "DD-APPLICATION-KEY": app,
    Accept: "application/json",
  };
}

/** The Datadog site requests go to (`DD_SITE`), read at call time. */
export function datadogSite(): string {
  return optionalEnv("DD_SITE", "datadoghq.com");
}

export interface DatadogClient {
  readonly get: (path: string) => Promise<unknown>;
  /** A POST that reads: Datadog takes long queries in a body. */
  readonly post: (path: string, body: unknown) => Promise<unknown>;
  readonly send: (method: string, path: string, body: unknown) => Promise<unknown>;
}

/**
 * The client. A read is cut off when Datadog stops answering; a write is not, since cutting it off
 * would hide whether it was applied. The global `fetch` is read per request, so a stub sees each.
 */
export function datadogClient(fetch?: JsonFetch): DatadogClient {
  const config: JsonApiConfig = {
    base: () => `https://api.${datadogSite()}`,
    label: LABEL,
    headers,
    ...(fetch === undefined ? {} : { fetch }),
  };
  const within = (ms: number): JsonApiConfig => ({
    ...config,
    fetch: fetch ?? ((url, init) => fetchWithTimeout(url, init, ms)),
  });
  const query = createJsonSender(within(QUERY_TIMEOUT_MS));
  const send = createJsonSender(config);
  return {
    get: createJsonGetter(within(GET_TIMEOUT_MS)),
    post: (path, body) => query("POST", path, body),
    send: (method, path, body) => send(method, path, body),
  };
}

/** An id the model hands in: no separator, dot segment, query or fragment can reach a path. */
export const idArg = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,128}$/, "a Datadog id: letters, digits, '_' and '-', 1 to 128");

/** A cost metric name: it goes into a query string, so its shape is checked here. */
export const metricArg = z
  .string()
  .regex(
    /^[A-Za-z][A-Za-z0-9_.]{0,199}$/,
    "a cost metric name such as aws.cost.amortized (letters, digits, '_' and '.')",
  );

/** The status of an error the getter or sender threw, read from the anchored prefix only. */
export function datadogStatus(err: unknown): number | undefined {
  if (!(err instanceof Error)) return undefined;
  const m = /^Datadog (?:[A-Z]+ \S+ )?(\d{3}):/.exec(err.message);
  return m?.[1] === undefined ? undefined : Number(m[1]);
}

/** `fn`'s result, with a 404 rethrown as `missing`. */
export async function orNotFound<T>(fn: () => Promise<T>, missing: string): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (datadogStatus(err) === 404) throw new Error(missing);
    throw err;
  }
}

/** The value at `path` in `root`, or undefined when any step is missing. */
export function at(root: unknown, path: readonly string[]): unknown {
  let value: unknown = root;
  for (const key of path) value = asRecord(value)?.[key];
  return value;
}

/**
 * The object at `path`, or an error naming the endpoint when a 200 reply lacks it. The body is
 * never quoted: it can name the people who made an object.
 */
export function requiredObject(
  root: unknown,
  path: readonly string[],
  endpoint: string,
): Record<string, unknown> {
  const value = asRecord(at(root, path));
  if (value === undefined) {
    throw new Error(`Datadog's reply to ${endpoint} has no ${path.join(".")}`);
  }
  return value;
}

/** The array at `path`, or an error naming the endpoint. */
export function requiredList(
  root: unknown,
  path: readonly string[],
  endpoint: string,
): readonly unknown[] {
  const value = at(root, path);
  if (!Array.isArray(value)) {
    throw new Error(`Datadog's reply to ${endpoint} has no ${path.join(".")} list`);
  }
  return value;
}

/** Maps every item of a list, counting the ones `map` cannot read. */
export function mapList<T>(
  raws: readonly unknown[],
  map: (raw: unknown) => T | null,
): { items: T[]; skipped: number } {
  const items: T[] = [];
  let skipped = 0;
  for (const raw of raws) {
    const item = map(raw);
    if (item === null) skipped++;
    else items.push(item);
  }
  return { items, skipped };
}

/** The strings of a list; anything else in it is left out. */
export function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

/** `path` with `params` appended, each value encoded exactly once. */
export function withQuery(path: string, params: URLSearchParams): string {
  const query = params.toString();
  return query === "" ? path : `${path}?${query}`;
}

/** An epoch-millisecond number as an ISO timestamp, or null when it is not a real instant. */
export function isoOrNull(value: unknown): string | null {
  if (typeof value !== "number") return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
