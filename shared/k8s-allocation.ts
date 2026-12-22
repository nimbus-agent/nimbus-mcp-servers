/**
 * k8s-allocation — the read-only Allocation API client that the `opencost` and `kubecost`
 * connectors share.
 *
 * OpenCost is the CNCF open-source core of Kubecost, and both serve the same Allocation reply:
 * `{ code, data: [ { "<key>": <allocation>, ... }, ... ] }`, where `data` holds one set per step
 * (a day here) and each set maps an aggregate key (a namespace, a controller) to one allocation.
 * What differs is small and is the {@link AllocationApi} a connector passes in: the path
 * (`/allocation` against `/model/allocation`), the query parameter that asks for idle cost
 * (`includeIdle` against `idle`), whether `step` is sent, and the environment variable names.
 *
 * Every reply shape here was written from the projects' published documentation (OpenCost's
 * swagger file and Kubecost's allocation API page), not from a live cluster: UNVERIFIED against
 * a running instance. The reader below therefore trusts nothing it is handed: each allocation becomes
 * the cost kit's {@link CostRow}; a row whose day or `totalCost` cannot be read is counted in
 * `skipped` rather than guessed or zeroed, a component cost that is not finite is left out of
 * `breakdown`, a property that is not a string is dropped, and a set that is not an object is
 * skipped.
 *
 * The base URL is the owner's own (a cluster-local service), so it is validated before use: http
 * or https only, no credentials in the URL, no query or fragment. The optional token is sent only
 * as `Authorization: Bearer`, and only when set (a cluster-local service is usually unauthenticated);
 * with a token set the base must be https, or http on a loopback host, so the token never travels in
 * clear text across a network.
 */

import { z } from "zod";
import {
  type CostListPage,
  type CostRow,
  costWindow,
  finiteNumber,
  MAX_EPOCH_MS,
  textOrNull,
  utcDay,
} from "./cost-kit.ts";
import {
  createJsonGetter,
  type JsonApiConfig,
  type JsonFetch,
  optionalEnv,
  requiredEnv,
} from "./env-json-api.ts";
import { mcpJsonResult as jsonResult } from "./mcp-tool-kit.ts";
import type { ZodToolRegistrar } from "./run-read-only-mcp-connector.ts";
import { stripTrailingSlashes } from "./strip-trailing-slashes.ts";

const DAY_MS = 86_400_000;

/** The longest window one call may ask for. A longer one is refused before any request. */
export const ALLOCATION_MAX_DAYS = 62;
const DEFAULT_DAYS = 7;
const ROW_LIMIT_DEFAULT = 5000;
const ROW_LIMIT_MAX = 20_000;

/** The properties kept on a row: the identity of what the cost belongs to, nothing else. */
const KEPT_PROPERTIES = [
  "cluster",
  "namespace",
  "controller",
  "controllerKind",
  "node",
  "pod",
  "container",
] as const;
const PROPERTY_MAX = 253;

/** The component cost fields of an allocation, carried in `breakdown`. */
const COMPONENT_FIELDS = [
  "cpuCost",
  "ramCost",
  "gpuCost",
  "pvCost",
  "networkCost",
  "loadBalancerCost",
  "sharedCost",
  "externalCost",
] as const;

/** What one connector says about its service. */
export interface AllocationApi {
  /** The tool name prefix and the label in an error, e.g. `opencost`. */
  readonly service: string;
  /** Display name, e.g. `OpenCost`. */
  readonly label: string;
  /** The environment variable holding the service's base URL. */
  readonly urlEnv: string;
  /** The optional environment variable holding a bearer token for an authenticating ingress. */
  readonly tokenEnv: string;
  /** The allocation path under the base URL. */
  readonly path: string;
  /** The query parameter that includes idle cost: OpenCost `includeIdle`, Kubecost `idle`. */
  readonly idleParam: string;
  /** Whether `step=1d` is sent (OpenCost's `/allocation` takes it; Kubecost's does not). */
  readonly sendStep: boolean;
  /** The injected clock: `Date.now` unless a test replaces it. */
  readonly now?: () => number;
}

function isLoopbackHost(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
}

/**
 * The service base URL from `urlEnv`: trimmed, http or https only, no userinfo, no query or
 * fragment, trailing slashes stripped. A bad value names the variable and nothing else.
 */
export function allocationBaseUrl(urlEnv: string, withToken = false): string {
  const raw = requiredEnv(urlEnv);
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`${urlEnv} must be an http or https URL`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`${urlEnv} must be an http or https URL`);
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new Error(`${urlEnv} must not carry credentials; use the token variable instead`);
  }
  if (parsed.search !== "" || parsed.hash !== "") {
    throw new Error(`${urlEnv} must not carry a query or a fragment`);
  }
  if (withToken && parsed.protocol === "http:" && !isLoopbackHost(parsed.hostname)) {
    throw new Error(
      `${urlEnv} must be https when a bearer token is set (the token would travel in clear text)`,
    );
  }
  return stripTrailingSlashes(raw);
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function keptProperties(raw: unknown): Record<string, string> {
  const source = asRecord(raw);
  const out: Record<string, string> = {};
  if (source === undefined) {
    return out;
  }
  for (const name of KEPT_PROPERTIES) {
    const value = source[name];
    if (typeof value === "string" && value !== "") {
      out[name] = value.slice(0, PROPERTY_MAX);
    }
  }
  return out;
}

/**
 * One allocation as a {@link CostRow} grouped by `aggregate`, or undefined when its day (from the
 * window, else its start) or its `totalCost` cannot be read.
 */
function rowOf(key: string, raw: unknown, aggregate: string): CostRow | undefined {
  const alloc = asRecord(raw);
  if (alloc === undefined) {
    return undefined;
  }
  const window = asRecord(alloc["window"]);
  const date = utcDay(window?.["start"]) ?? utcDay(alloc["start"]);
  const amount = finiteNumber(alloc["totalCost"]);
  if (date === null || amount === null) {
    return undefined;
  }
  const breakdown: Record<string, number> = {};
  for (const field of COMPONENT_FIELDS) {
    const value = finiteNumber(alloc[field]);
    if (value !== null) {
      breakdown[field] = value;
    }
  }
  const attributes = keptProperties(alloc["properties"]);
  const start = textOrNull(window?.["start"] ?? alloc["start"]);
  const end = textOrNull(window?.["end"] ?? alloc["end"]);
  const name = textOrNull(alloc["name"]);
  if (start !== null) attributes["start"] = start.slice(0, PROPERTY_MAX);
  if (end !== null) attributes["end"] = end.slice(0, PROPERTY_MAX);
  if (name !== null && name !== key) attributes["name"] = name.slice(0, PROPERTY_MAX);
  const minutes = finiteNumber(alloc["minutes"]);
  return {
    date,
    amount,
    currency: null,
    groups: [{ name: aggregate, value: key }],
    ...(Object.keys(breakdown).length > 0 ? { breakdown } : {}),
    ...(minutes === null ? {} : { usage: { minutes } }),
    ...(Object.keys(attributes).length > 0 ? { attributes } : {}),
  };
}

/**
 * The rows of an Allocation reply. `data` must be an array of sets (an empty one is a valid, empty
 * read; a missing or non-array `data` is an error, never an empty page); a set that is not an object
 * is skipped. A reply with a `code` other than 200 is an error the caller has already thrown.
 */
export function allocationRows(
  root: unknown,
  offset: number,
  limit: number,
  span: AllocationSpan,
  aggregate: string,
): CostListPage<CostRow> {
  const data = asRecord(root)?.["data"];
  if (!Array.isArray(data)) {
    throw new TypeError("the allocation reply has no data array");
  }
  const rows: { row: CostRow; key: string }[] = [];
  let skipped = 0;
  for (const set of data) {
    for (const [key, raw] of Object.entries(asRecord(set) ?? {})) {
      const row = rowOf(key, raw, aggregate);
      if (row === undefined) {
        skipped += 1;
      } else {
        rows.push({ row, key });
      }
    }
  }
  // A stable order, so that a page boundary falls on the same row when the window is read again.
  rows.sort((a, b) => compareText(a.row.date, b.row.date) || compareText(a.key, b.key));
  const end = offset + limit;
  return {
    items: rows.slice(offset, end).map((r) => r.row),
    nextCursor: end < rows.length ? cursorOf(end, span) : null,
    skipped,
  };
}

/** Code-unit order: the same on every machine, unlike a locale compare. */
function compareText(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

/** The window of one listing as the service takes it: Unix seconds, start (UTC midnight) then end. */
interface AllocationSpan {
  readonly startSec: number;
  readonly endSec: number;
}

/**
 * `<offset>:<startSec>,<endSec>`: where a page resumes AND the window it was read in, so every page
 * of one listing reads the same window even when the clock crosses UTC midnight between two calls.
 */
const PAGE_CURSOR = /^([1-9]\d{0,6}):(\d{1,11}),(\d{1,11})$/;

function cursorOf(offset: number, span: AllocationSpan): string {
  return `${String(offset)}:${String(span.startSec)},${String(span.endSec)}`;
}

/** The resume point a cursor stands for, or undefined for the first page. */
function resumeFromCursor(
  cursor: string | null | undefined,
): { offset: number; span: AllocationSpan } | undefined {
  if (cursor === undefined || cursor === null) {
    return undefined;
  }
  const m = PAGE_CURSOR.exec(cursor);
  const [, offset, startSec, endSec] = m ?? [];
  if (offset === undefined || startSec === undefined || endSec === undefined) {
    throw new Error("cursor must be the nextCursor of a previous page");
  }
  const span = { startSec: Number(startSec), endSec: Number(endSec) };
  checkSpan(span);
  return { offset: Number(offset), span };
}

function checkSpan(span: AllocationSpan): void {
  if (span.endSec <= span.startSec) {
    throw new Error("untilMs must be after sinceMs");
  }
  if (span.endSec - span.startSec > ALLOCATION_MAX_DAYS * (DAY_MS / 1000)) {
    throw new Error(`the window may not exceed ${String(ALLOCATION_MAX_DAYS)} days`);
  }
}

const AGGREGATE =
  /^(?:cluster|node|namespace|controllerKind|controller|service|pod|container|(?:label|annotation):[A-Za-z0-9_./-]{1,253})$/;

function listSchema() {
  return z.object({
    sinceMs: z.number().int().min(0).max(MAX_EPOCH_MS).optional(),
    untilMs: z.number().int().min(0).max(MAX_EPOCH_MS).optional(),
    aggregate: z.string().regex(AGGREGATE).optional(),
    includeIdle: z.boolean().optional(),
    cursor: z.string().nullable().optional(),
    limit: z.number().int().min(1).max(ROW_LIMIT_MAX).optional(),
  });
}

/**
 * The window to ask for, in Unix seconds: the start moved back to UTC midnight so the day steps line
 * up with UTC days, the end the caller's `untilMs` (default now). The endpoints are compared BEFORE
 * the start is rounded, so a reversed pair is refused rather than widened into a query; a range
 * longer than {@link ALLOCATION_MAX_DAYS} days is an error too.
 */
export function allocationWindow(
  sinceMs: number | undefined,
  untilMs: number | undefined,
  nowMs: number,
): AllocationSpan {
  const { startMs, endMs } = costWindow(sinceMs, untilMs, nowMs, {
    defaultDays: DEFAULT_DAYS,
    maxDays: ALLOCATION_MAX_DAYS,
  });
  // `defaultDays` is set, so the start is never open here.
  const span = { startSec: (startMs ?? 0) / 1000, endSec: Math.floor(endMs / 1000) };
  checkSpan(span);
  return span;
}

/**
 * The JSON client config for a service: the base URL from `urlEnv` (validated per request, so the
 * token rule is judged against the token set at that moment) and the optional bearer token.
 * `kubecost`'s budget and alert tools reuse it, so every request to the service is built one way.
 */
export function allocationJsonConfig(api: AllocationApi, fetch?: JsonFetch): JsonApiConfig {
  return {
    base: () => allocationBaseUrl(api.urlEnv, optionalEnv(api.tokenEnv, "") !== ""),
    label: api.label,
    headers: () => {
      const token = optionalEnv(api.tokenEnv, "");
      return {
        Accept: "application/json",
        ...(token === "" ? {} : { Authorization: `Bearer ${token}` }),
      };
    },
    ...(fetch === undefined ? {} : { fetch }),
  };
}

/**
 * The lowercased host (with its port, when not the scheme's default) of the service's validated
 * base URL: what a write that names no object of its own is scoped to.
 */
export function allocationHost(urlEnv: string): string {
  return new URL(allocationBaseUrl(urlEnv)).host.toLowerCase();
}

/** Registers `<service>_allocation_list`. Every request is a GET. */
export function registerAllocationTools(reg: ZodToolRegistrar, api: AllocationApi): void {
  const getter = createJsonGetter(allocationJsonConfig(api));
  const now = api.now ?? Date.now;
  reg(
    `${api.service}_allocation_list`,
    `List ${api.label} cost allocations (\`GET ${api.path}\`), one row per allocation per UTC day. \`sinceMs\` / \`untilMs\` (epoch milliseconds; the start is moved back to UTC midnight; \`untilMs\` defaults to now, \`sinceMs\` to 7 days before it; at most ${String(ALLOCATION_MAX_DAYS)} days) bound the window. \`aggregate\` is one of cluster, node, namespace (default), controllerKind, controller, service, pod, container, or label:<name> / annotation:<name>. Idle cost is left out unless \`includeIdle\` is true. Rows are ordered by date then key and paged: returns \`{ items, nextCursor, skipped }\`, where \`nextCursor\` (it carries the window, so every page reads the same one) goes back as \`cursor\` for the next page (null on the last; each page asks the service again) and \`limit\` (default ${String(ROW_LIMIT_DEFAULT)}) is the page size. Each item is the shared cost row \`{ date, amount, currency, groups, breakdown?, usage?, attributes? }\`: \`amount\` is the allocation's totalCost; \`currency\` is null (the API does not report it; costs are in the currency the cluster's pricing is configured for); \`groups\` is \`[{ name: <aggregate>, value: <key> }]\`; \`breakdown\` holds the finite component costs (cpuCost, ramCost, gpuCost, pvCost, networkCost, loadBalancerCost, sharedCost, externalCost); \`usage\` holds \`minutes\`; \`attributes\` holds the cluster, namespace, controller, controllerKind, node, pod and container properties, the allocation's start and end, and its name when it differs from the key. \`skipped\` counts allocations whose day or totalCost could not be read; such a row is never returned as a zero. The first day and the last are partial when the window does not start or end at midnight.`,
    listSchema(),
    async (p) => {
      const resume = resumeFromCursor(p.cursor);
      const span = resume?.span ?? allocationWindow(p.sinceMs, p.untilMs, now());
      const search = new URLSearchParams({
        window: `${String(span.startSec)},${String(span.endSec)}`,
        aggregate: p.aggregate ?? "namespace",
        accumulate: "false",
      });
      search.set(api.idleParam, String(p.includeIdle === true));
      if (api.sendStep) {
        search.set("step", "1d");
      }
      const root = await getter(`${api.path}?${search.toString()}`);
      const code = asRecord(root)?.["code"];
      if (typeof code === "number" && code !== 200) {
        throw new Error(`${api.label} ${String(code)}: the allocation query was refused`);
      }
      return jsonResult(
        allocationRows(
          root,
          resume?.offset ?? 0,
          p.limit ?? ROW_LIMIT_DEFAULT,
          span,
          p.aggregate ?? "namespace",
        ),
      );
    },
  );
}
