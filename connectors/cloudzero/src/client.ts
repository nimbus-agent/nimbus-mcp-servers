import { z } from "zod";
import {
  createJsonGetter,
  createJsonSender,
  envAuthHeaders,
  type JsonApiConfig,
  type JsonFetch,
} from "../../../shared/env-json-api.ts";
import { asRecord } from "../../../shared/search-filter.ts";

/**
 * CloudZero API v2. The base is fixed: no variable or argument can send the key to another host.
 *
 * Every reply shape here was written from CloudZero's published OpenAPI (the reference pages at
 * docs.cloudzero.com, read 2026-12-22), not from a live account: UNVERIFIED against one.
 */
export const CLOUDZERO_BASE = "https://api.cloudzero.com";

const LABEL = "CloudZero";
const TEST_KEY_ENV = "CLOUDZERO_TEST_KEY";

/** The raw key in `Authorization`: CloudZero says it is not a bearer token, so no prefix. */
const authHeaders = envAuthHeaders({ env: "CLOUDZERO_API_KEY", scheme: "" });

/** Whether CLOUDZERO_TEST_KEY is set, read at call time. */
export function testMode(): boolean {
  const key = process.env[TEST_KEY_ENV];
  return key !== undefined && key !== "";
}

/** `answer` with `testMode: true` added while CLOUDZERO_TEST_KEY is set. */
export function withTestMode<T extends object>(answer: T): T | (T & { testMode: true }) {
  return testMode() ? { ...answer, testMode: true } : answer;
}

type Getter = (path: string) => Promise<unknown>;
type Sender = (
  method: string,
  path: string,
  body: unknown,
  extraHeaders?: Record<string, string>,
) => Promise<unknown>;

export interface CloudzeroClient {
  readonly get: Getter;
  readonly send: Sender;
}

export interface CloudzeroClients {
  /** Views, budgets and insights: the endpoints that document test mode. */
  readonly testable: CloudzeroClient;
  /** Billing and Optimize, which document no test mode. */
  readonly plain: CloudzeroClient;
}

function client(config: JsonApiConfig): CloudzeroClient {
  return { get: createJsonGetter(config), send: createJsonSender(config) };
}

/**
 * The two clients. `fetch` stays undefined unless a test injects one, so the shared kit reads
 * the global `fetch` per request and a stubbed one sees every call.
 */
export function cloudzeroClients(fetch?: JsonFetch): CloudzeroClients {
  const plain: JsonApiConfig = {
    base: CLOUDZERO_BASE,
    label: LABEL,
    headers: authHeaders,
    ...(fetch === undefined ? {} : { fetch }),
  };
  const testable: JsonApiConfig = {
    ...plain,
    headers: () => {
      const key = process.env[TEST_KEY_ENV];
      return {
        ...authHeaders(),
        ...(key === undefined || key === "" ? {} : { "cloudzero-test-key": key }),
      };
    },
  };
  return { testable: client(testable), plain: client(plain) };
}

/**
 * A CloudZero object id the model hands in: letters, digits, `_`, `.`, `:` and `-`, never `.` or
 * `..` alone, so no separator, dot segment, query or fragment reaches a path. It is still
 * `encodeURIComponent`-encoded where it goes into one.
 */
export const ID = /^[A-Za-z0-9_.:-]{1,128}$/;

export const idArg = z
  .string()
  .regex(ID, "a CloudZero id: letters, digits, '_', '.', ':' and '-' only, 1 to 128 characters")
  .refine((s) => s !== "." && s !== "..", "a CloudZero id may not be '.' and '..'");

const CURSOR_MESSAGE = "cursor must be the nextCursor of a previous page";
const CURSOR_MAX = 8192;

/** Printable ASCII with no space (0x21 to 0x7E), 1 to 8192 characters. */
function isCursor(s: string): boolean {
  if (s.length < 1 || s.length > CURSOR_MAX) return false;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x21 || c > 0x7e) return false;
  }
  return true;
}

/** A cursor the model hands back: what {@link checkedNextCursor} would have returned. */
export const cursorArg = z.string().refine(isCursor, CURSOR_MESSAGE);

/**
 * The `pagination.cursor.next_cursor` of a reply, or null on the last page. A cursor this
 * connector could not take back is never handed to the model: when CloudZero says a next page
 * exists, that is an error; otherwise the listing ends.
 */
export function checkedNextCursor(root: unknown): string | null {
  const page = asRecord(asRecord(asRecord(root)?.["pagination"])?.["cursor"]);
  const cursor = page?.["next_cursor"];
  if (typeof cursor === "string" && isCursor(cursor)) return cursor;
  // A next page this connector cannot page to must not read as the last page: a total built from
  // the items so far would be short, and say nothing.
  if (page?.["has_next"] === true) {
    throw new Error("CloudZero returned a next page this connector cannot page to");
  }
  return null;
}

/**
 * A dimension id to group by (`Service`, `Tag:Name`, `CZ:Defined:ServiceDetail`,
 * `User:Defined:AccountName`, `Tag:cost=center`). It reaches the URL only as a query value, so it
 * is encoded there; the shape still keeps out anything a dimension id is not.
 */
export const GROUP_DIMENSION = /^[A-Za-z][A-Za-z0-9_.:/ +=@-]{0,127}$/;
/** A `filters` key: a {@link GROUP_DIMENSION}, or one negated with a leading `!`. */
export const FILTER_DIMENSION = /^!?[A-Za-z][A-Za-z0-9_.:/ +=@-]{0,127}$/;

export const groupDimensionArg = z
  .string()
  .regex(GROUP_DIMENSION, "a CloudZero dimension id such as Service, Region or Tag:Name");

/** Whether `s` holds a C0 control character or DEL. */
export function hasControlChar(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) return true;
  }
  return false;
}

/** Dimension id to the values to keep (or, for a `!` key, to leave out): 0 to 10 keys. */
export const filtersArg = z
  .record(
    z
      .string()
      .regex(FILTER_DIMENSION, "a CloudZero dimension id, optionally negated with a leading '!'"),
    z
      .array(
        z
          .string()
          .min(1)
          .max(256)
          .refine((s) => !hasControlChar(s), "a filter value with no control characters"),
      )
      .min(1)
      .max(50),
  )
  .refine((r) => Object.keys(r).length <= 10, "filters takes at most 10 dimensions");

/** A list page's `limit`: 1 to 500, default 100. */
export const limitArg = z.number().int().min(1).max(500).optional();
export const DEFAULT_LIMIT = 100;

/**
 * The HTTP status of an error the shared getter or sender threw (`CloudZero <status>: …` or
 * `CloudZero <METHOD> <path> <status>: …`), read from the anchored prefix only.
 */
export function cloudzeroStatus(err: unknown): number | undefined {
  if (!(err instanceof Error)) return undefined;
  const m = /^CloudZero (?:[A-Z]+ \S+ )?(\d{3}):/.exec(err.message);
  return m?.[1] === undefined ? undefined : Number(m[1]);
}

/** `fn`'s result, with a status in `statuses` (404 by default) rethrown as `missing`. */
export async function orNotFound<T>(
  fn: () => Promise<T>,
  missing: string,
  statuses: readonly number[] = [404],
): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    const status = cloudzeroStatus(err);
    if (status !== undefined && statuses.includes(status)) throw new Error(missing);
    throw err;
  }
}

/**
 * `root[key]`, or an error naming the endpoint when a 200 reply lacks it. The body is never
 * quoted: a reply under an unexpected key could carry a view's recipients.
 */
export function required(root: unknown, key: string, endpoint: string): unknown {
  const value = asRecord(root)?.[key];
  if (value === undefined || value === null) {
    throw new Error(`CloudZero's reply to ${endpoint} has no ${key}`);
  }
  return value;
}

/** {@link required}, as an array. */
export function requiredList(root: unknown, key: string, endpoint: string): readonly unknown[] {
  const value = required(root, key, endpoint);
  if (!Array.isArray(value)) throw new Error(`CloudZero's reply to ${endpoint} has no ${key} list`);
  return value;
}

/** `path` with `params` appended, each value encoded exactly once. */
export function withQuery(path: string, params: URLSearchParams): string {
  const query = params.toString();
  return query === "" ? path : `${path}?${query}`;
}
