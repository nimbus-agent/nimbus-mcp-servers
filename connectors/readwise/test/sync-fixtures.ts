// A fake Readwise API shared by the sync tests.

import { expect } from "bun:test";
import { type SyncResponse, validateSyncResponse } from "@nimbus-dev/sdk/sync";
import {
  encodeReadwiseCursor,
  READWISE_SYNC_RESPONSE_BUDGET_BYTES,
  type ReadwiseFetch,
  readwiseSyncPage,
  syncResponseBytes,
} from "../src/sync.ts";

export const TOKEN = "rw-SECRET-token-0123456789";
export const BASE = "https://readwise.io";
/** A whole second, so an HTTP-date (second precision) round-trips exactly. */
export const NOW = 1_760_000_000_000;
/** The gateway's `RAW_META_MAX_BYTES`. */
const META_MAX_BYTES = 65_536;
const ITEM_TYPES = new Set(["highlight", "book"]);

// ─── Every response is checked here ───────────────────────────────────────────

/** What the gateway's `parseSyncResponse` refuses or drops beyond the SDK's structural check. */
function gatewayProblems(r: SyncResponse): string[] {
  if (r.status !== "ok") {
    return [];
  }
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const item of r.items) {
    const raw = item as Record<string, unknown>;
    if (!ITEM_TYPES.has(item.type)) problems.push(`undeclared type ${item.type}`);
    if ("service" in raw || "syncedAt" in raw) problems.push("service/syncedAt on an item");
    if (raw["body"] !== undefined && raw["bodyPreview"] !== undefined)
      problems.push("body+preview");
    if (Buffer.byteLength(JSON.stringify(item.metadata), "utf8") > META_MAX_BYTES) {
      problems.push(`oversized metadata on ${item.externalId}`);
    }
    if (seen.has(item.externalId)) problems.push(`duplicate externalId ${item.externalId}`);
    seen.add(item.externalId);
  }
  return problems;
}

/**
 * Every response's gate. Over `budget` is allowed only for a ONE-item response: the walk sends a
 * single item even when it alone is over budget, so it always progresses.
 */
export function check(
  response: SyncResponse,
  budget: number = READWISE_SYNC_RESPONSE_BUDGET_BYTES,
): SyncResponse {
  const wire = JSON.stringify(response);
  const verdict = validateSyncResponse(JSON.parse(wire) as unknown);
  if (!verdict.ok) {
    throw new Error(`invalid sync response: ${verdict.reason}`);
  }
  expect(gatewayProblems(response)).toEqual([]);
  expect(wire).not.toContain(TOKEN);
  const singleItem = response.status === "ok" && response.items.length === 1;
  if (!singleItem) {
    expect(syncResponseBytes(response)).toBeLessThanOrEqual(budget);
  }
  return response;
}

// ─── A fake Readwise behind an injected fetch ────────────────────────────────

type Stream = "highlights" | "books";

interface FakeRequest {
  readonly url: string;
  readonly stream: Stream;
  readonly page: number;
  readonly headers: Record<string, string>;
}

interface FakeConfig {
  readonly highlights?: unknown[][];
  readonly books?: unknown[][];
  /** Overrides the DRF page for one request; `undefined` falls through to the page tables. */
  readonly override?: (stream: Stream, page: number) => Response | undefined;
  /** `next` is non-null on every page, however many pages exist. */
  readonly endlessNext?: boolean;
}

export function fakeReadwise(config: FakeConfig): {
  fetch: ReadwiseFetch;
  requests: FakeRequest[];
} {
  const requests: FakeRequest[] = [];
  const fetch: ReadwiseFetch = (url, init) => {
    const u = new URL(url);
    const stream: Stream = u.pathname === "/api/v2/books/" ? "books" : "highlights";
    const page = Number(u.searchParams.get("page"));
    requests.push({
      url,
      stream,
      page,
      headers: Object.fromEntries(new Headers(init.headers).entries()),
    });
    const override = config.override?.(stream, page);
    if (override !== undefined) {
      return Promise.resolve(override);
    }
    const pages = (stream === "books" ? config.books : config.highlights) ?? [[]];
    const results = pages[page - 1] ?? [];
    const hasNext = config.endlessNext === true || page < pages.length;
    return Promise.resolve(
      Response.json({
        count: 0,
        next: hasNext ? `${BASE}${u.pathname}?page=${String(page + 1)}` : null,
        previous: null,
        results,
      }),
    );
  };
  return { fetch, requests };
}

const SIGNED_IN: { readonly token: string | undefined } = { token: TOKEN };

export async function respond(
  cursor: string | null,
  fake: { fetch: ReadwiseFetch },
  auth = SIGNED_IN,
  budgetBytes: number = READWISE_SYNC_RESPONSE_BUDGET_BYTES,
): Promise<SyncResponse> {
  return check(
    await readwiseSyncPage(cursor, {
      token: auth.token,
      fetch: fake.fetch,
      now: () => NOW,
      budgetBytes,
    }),
    budgetBytes,
  );
}

export function okOf(r: SyncResponse): Extract<SyncResponse, { status: "ok" }> {
  if (r.status !== "ok") {
    throw new Error(`expected status ok, got ${r.status}`);
  }
  return r;
}

export function highlight(id: number): Record<string, unknown> {
  return { id, text: `highlight ${String(id)}`, updated: "2024-03-02T08:00:00.000Z" };
}

export function book(id: number): Record<string, unknown> {
  return { id, title: `book ${String(id)}`, updated: "2024-03-02T08:00:00.000Z" };
}

export const BOOKS_1 = encodeReadwiseCursor({ stream: "books", page: 1 });
