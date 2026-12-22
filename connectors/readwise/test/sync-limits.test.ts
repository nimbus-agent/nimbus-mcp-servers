// The sync size budget, its errors and the sync tool.

import { afterEach, describe, expect, test } from "bun:test";
import { SYNC_TOOL_NAME, type SyncResponse } from "@nimbus-dev/sdk/sync";
import type { McpListResult, ZodObjectSchema } from "../../../shared/mcp-tool-kit.ts";
import type { ZodToolRegistrar } from "../../../shared/run-read-only-mcp-connector.ts";
import {
  decodeReadwiseCursor,
  encodeReadwiseCursor,
  READWISE_RESTING_CURSOR,
  READWISE_SYNC_RESPONSE_BUDGET_BYTES,
  type ReadwiseFetch,
  readwiseSyncPage,
  syncResponseBytes,
} from "../src/sync.ts";
import { registerReadwiseSyncTool } from "../src/sync-tool.ts";
import {
  BOOKS_1,
  book,
  check,
  fakeReadwise,
  highlight,
  NOW,
  okOf,
  respond,
  TOKEN,
} from "./sync-fixtures.ts";

// ─── Size budget ──────────────────────────────────────────────────────────────

function longHighlight(id: number, chars: number): Record<string, unknown> {
  const text = `${String(id)} ${"long highlight text ".repeat(Math.ceil(chars / 20))}`.slice(
    0,
    chars,
  );
  return { id, text, note: null, updated: "2024-03-02T08:00:00.000Z" };
}

/**
 * Calls from `start` until the cursor leaves `stream` page `page`, as the gateway would, and
 * returns every response. Each one goes through `check()` with `budget`.
 */
async function drainPage(
  start: string | null,
  fake: { fetch: ReadwiseFetch },
  budget: number,
  stream: "highlights" | "books",
  page: number,
): Promise<Extract<SyncResponse, { status: "ok" }>[]> {
  const out: Extract<SyncResponse, { status: "ok" }>[] = [];
  let cursor = start;
  for (let calls = 0; calls < 200; calls += 1) {
    const r = okOf(await respond(cursor, fake, { token: TOKEN }, budget));
    out.push(r);
    const at = decodeReadwiseCursor(r.cursor);
    if (!r.hasMore || at === null || at.stream !== stream || at.page !== page || !at.skip) {
      return out;
    }
    cursor = r.cursor;
  }
  throw new Error("the page never finished");
}

describe("size budget", () => {
  test("the budget is 3 MiB", () => {
    expect(READWISE_SYNC_RESPONSE_BUDGET_BYTES).toBe(3 * 1024 * 1024);
  });

  test("a skip cursor round-trips, and skip 0 is the plain cursor", () => {
    const c = encodeReadwiseCursor({ stream: "highlights", page: 2, skip: 7 });
    expect(c).toBe(
      `nimbus-readwise1:${Buffer.from('{"stream":"highlights","page":2,"skip":7}', "utf8").toString("base64url")}`,
    );
    expect(decodeReadwiseCursor(c)).toEqual({ stream: "highlights", page: 2, skip: 7 });
    expect(encodeReadwiseCursor({ stream: "books", page: 1, skip: 0 })).toBe(BOOKS_1);
  });

  test("an over-budget last highlights page splits; the pieces concatenate to the unsplit page and the last hands off to books", async () => {
    const rows = Array.from({ length: 12 }, (_, i) => longHighlight(i + 1, 900));
    const unsplit = okOf(await respond(null, fakeReadwise({ highlights: [rows] })));
    expect(unsplit.items).toHaveLength(12);
    const budget = Math.floor(syncResponseBytes(unsplit) / 3);

    const fake = fakeReadwise({ highlights: [rows] });
    const parts = await drainPage(null, fake, budget, "highlights", 1);
    expect(parts.length).toBeGreaterThanOrEqual(3);
    expect(parts.flatMap((p) => p.items)).toEqual(unsplit.items);
    // Every piece but the last resumes the same page after what it returned.
    let returned = 0;
    for (const p of parts.slice(0, -1)) {
      returned += p.items.length;
      expect(p.items.length).toBeGreaterThan(0);
      expect(p.hasMore).toBe(true);
      expect(decodeReadwiseCursor(p.cursor)).toEqual({
        stream: "highlights",
        page: 1,
        skip: returned,
      });
    }
    const last = parts.at(-1);
    expect(last?.cursor).toBe(BOOKS_1);
    expect(last?.hasMore).toBe(true);
    expect(fake.requests.every((q) => q.stream === "highlights" && q.page === 1)).toBe(true);
  });

  test("a split page with a next page continues to it only after its last item", async () => {
    const rows = Array.from({ length: 8 }, (_, i) => longHighlight(i + 1, 900));
    const fake = fakeReadwise({ highlights: [rows, [highlight(100)]] });
    const parts = await drainPage(null, fake, 6000, "highlights", 1);
    expect(parts.length).toBeGreaterThanOrEqual(2);
    expect(parts.flatMap((p) => p.items).map((i) => i.externalId)).toEqual(
      rows.map((r) => String(r["id"])),
    );
    expect(parts.at(-1)?.cursor).toBe(encodeReadwiseCursor({ stream: "highlights", page: 2 }));
  });

  test("a split last books page ends the pass with the resting cursor", async () => {
    const rows = Array.from({ length: 8 }, (_, i) => ({
      ...book(i + 1),
      document_note: "n".repeat(900),
    }));
    const parts = await drainPage(BOOKS_1, fakeReadwise({ books: [rows] }), 6000, "books", 1);
    expect(parts.length).toBeGreaterThanOrEqual(2);
    expect(parts.slice(0, -1).every((p) => p.hasMore)).toBe(true);
    expect(parts.at(-1)?.cursor).toBe(READWISE_RESTING_CURSOR);
    expect(parts.at(-1)?.hasMore).toBe(false);
    expect(parts.flatMap((p) => p.items)).toHaveLength(8);
  });

  test("a skip cursor resumes after that many mapped items of the same page", async () => {
    // Row 2 has no id and maps to nothing: skip counts MAPPED items, so skip 2 drops ids 1 and 3.
    const rows = [highlight(1), { text: "no id" }, highlight(3), highlight(4), highlight(5)];
    const fake = fakeReadwise({ highlights: [rows] });
    const cursor = encodeReadwiseCursor({ stream: "highlights", page: 1, skip: 2 });
    const r = okOf(await respond(cursor, fake));
    expect(fake.requests.map((q) => [q.stream, q.page])).toEqual([["highlights", 1]]);
    expect(r.items.map((i) => i.externalId)).toEqual(["4", "5"]);
    expect(r.cursor).toBe(BOOKS_1);
    expect(r.hasMore).toBe(true);
  });

  test("a skip past the page's end reads as the page's end", async () => {
    const fake = fakeReadwise({ highlights: [[highlight(1)]] });
    const cursor = encodeReadwiseCursor({ stream: "highlights", page: 1, skip: 5 });
    expect(await respond(cursor, fake)).toEqual({
      status: "ok",
      items: [],
      cursor: BOOKS_1,
      hasMore: true,
    });
  });

  test("an item alone over budget still goes out, one per call, so the walk progresses", async () => {
    const rows = [longHighlight(1, 900), longHighlight(2, 900), longHighlight(3, 900)];
    const parts = await drainPage(null, fakeReadwise({ highlights: [rows] }), 100, "highlights", 1);
    expect(parts.map((p) => p.items.map((i) => i.externalId))).toEqual([["1"], ["2"], ["3"]]);
    expect(parts.at(-1)?.cursor).toBe(BOOKS_1);
  });

  test("at the real budget, a page of 1000 long highlights splits under 3 MiB and loses nothing", async () => {
    const rows = Array.from({ length: 1000 }, (_, i) => longHighlight(i + 1, 2000));
    const fake = fakeReadwise({ highlights: [rows] });
    const parts = await drainPage(null, fake, READWISE_SYNC_RESPONSE_BUDGET_BYTES, "highlights", 1);
    expect(parts.length).toBeGreaterThanOrEqual(2);
    for (const p of parts) {
      expect(syncResponseBytes(p)).toBeLessThanOrEqual(READWISE_SYNC_RESPONSE_BUDGET_BYTES);
    }
    const ids = parts.flatMap((p) => p.items.map((i) => i.externalId));
    expect(ids).toEqual(rows.map((r) => String(r["id"])));
  }, 30_000);
});

// ─── Errors ───────────────────────────────────────────────────────────────────

function status(code: number, headers: Record<string, string> = {}): () => Response {
  return () => new Response("upstream says no", { status: code, headers });
}

describe("errors", () => {
  test("429 with delta-seconds Retry-After → rate_limited, retryAfterMs in ms", async () => {
    const r = await respond(null, fakeReadwise({ override: status(429, { "Retry-After": "7" }) }));
    expect(r).toEqual({ status: "rate_limited", retryAfterMs: 7000 });
  });

  test("429 with an HTTP-date Retry-After → ms until then", async () => {
    const at = new Date(NOW + 30_000).toUTCString();
    const r = await respond(null, fakeReadwise({ override: status(429, { "Retry-After": at }) }));
    expect(r).toEqual({ status: "rate_limited", retryAfterMs: 30_000 });
  });

  test("429 with an HTTP-date in the past → 0", async () => {
    const at = new Date(NOW - 30_000).toUTCString();
    const r = await respond(null, fakeReadwise({ override: status(429, { "Retry-After": at }) }));
    expect(r).toEqual({ status: "rate_limited", retryAfterMs: 0 });
  });

  test("429 without Retry-After → rate_limited with no retryAfterMs", async () => {
    const r = await respond(null, fakeReadwise({ override: status(429) }));
    expect(r).toStrictEqual({ status: "rate_limited" });
    expect(Object.keys(r)).toEqual(["status"]);
  });

  for (const bad of ["soon", "-5", "1.5", "", "99999999999999999999"]) {
    test(`429 with an unusable Retry-After ${JSON.stringify(bad)} omits retryAfterMs`, async () => {
      const r = await respond(
        null,
        fakeReadwise({ override: status(429, { "Retry-After": bad }) }),
      );
      expect(r).toStrictEqual({ status: "rate_limited" });
    });
  }

  test("429 during books is rate_limited too", async () => {
    const r = await respond(
      BOOKS_1,
      fakeReadwise({ override: status(429, { "Retry-After": "1" }) }),
    );
    expect(r).toEqual({ status: "rate_limited", retryAfterMs: 1000 });
  });

  for (const code of [401, 403]) {
    for (const cursor of [null, BOOKS_1]) {
      test(`${String(code)} → unauthenticated (${cursor === null ? "highlights" : "books"})`, async () => {
        const r = await respond(cursor, fakeReadwise({ override: status(code) }));
        expect(r).toStrictEqual({ status: "unauthenticated" });
      });
    }
  }

  test("a 500 mid-highlights ends the highlights stream and hands off to books", async () => {
    const fake = fakeReadwise({ override: status(500) });
    const r = await respond(encodeReadwiseCursor({ stream: "highlights", page: 3 }), fake);
    expect(r).toEqual({ status: "ok", items: [], cursor: BOOKS_1, hasMore: true });
  });

  test("a 404 on highlights page 1 hands off to books", async () => {
    const r = await respond(null, fakeReadwise({ override: status(404) }));
    expect(r).toEqual({ status: "ok", items: [], cursor: BOOKS_1, hasMore: true });
  });

  test("a parse error mid-books ends the pass with the resting cursor", async () => {
    const fake = fakeReadwise({ override: () => new Response("{not json", { status: 200 }) });
    const r = await respond(encodeReadwiseCursor({ stream: "books", page: 2 }), fake);
    expect(r).toEqual({
      status: "ok",
      items: [],
      cursor: "nimbus-readwise1:eyJwYXNzIjoxfQ",
      hasMore: false,
    });
  });

  test("a 502 on books ends the pass with the resting cursor", async () => {
    const r = await respond(BOOKS_1, fakeReadwise({ override: status(502) }));
    expect(r).toEqual({ status: "ok", items: [], cursor: READWISE_RESTING_CURSOR, hasMore: false });
  });

  for (const token of [undefined, "", "   ", "\t\n"]) {
    test(`a blank token (${JSON.stringify(token)}) → unauthenticated with no request`, async () => {
      const fake = fakeReadwise({ highlights: [[highlight(1)]] });
      const r = await respond(null, fake, { token });
      expect(r).toStrictEqual({ status: "unauthenticated" });
      expect(fake.requests).toHaveLength(0);
    });
  }

  test("the token is trimmed before it is sent", async () => {
    const fake = fakeReadwise({ highlights: [[highlight(1)]] });
    await respond(null, fake, { token: `  ${TOKEN}  ` });
    expect(fake.requests[0]?.headers["authorization"]).toBe(`Token ${TOKEN}`);
  });

  test("a network failure propagates, and its error never carries the token", async () => {
    const fetch: ReadwiseFetch = (_url, init) =>
      Promise.reject(
        new Error(`connect ECONNREFUSED (sent ${new Headers(init.headers).get("authorization")})`),
      );
    let caught: unknown;
    try {
      await readwiseSyncPage(null, { token: TOKEN, fetch, now: () => NOW });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(Error);
    const message = caught instanceof Error ? `${caught.message} ${String(caught.stack)}` : "";
    expect(message).toContain("ECONNREFUSED");
    expect(message).not.toContain(TOKEN);
  });

  test("no failing path echoes the token, even when Readwise does", async () => {
    const echo =
      (code: number): (() => Response) =>
      () =>
        new Response(`bad token ${TOKEN}`, { status: code, headers: { "Retry-After": TOKEN } });
    for (const code of [400, 401, 403, 429, 500]) {
      for (const cursor of [null, BOOKS_1]) {
        const r = await respond(cursor, fakeReadwise({ override: echo(code) }));
        expect(JSON.stringify(r)).not.toContain(TOKEN);
      }
    }
    const parse = () => new Response(`{${TOKEN}`, { status: 200 });
    const r = await respond(null, fakeReadwise({ override: parse }));
    expect(JSON.stringify(r)).not.toContain(TOKEN);
  });
});

// ─── The MCP tool ─────────────────────────────────────────────────────────────

interface Captured {
  readonly name: string;
  readonly schema: ZodObjectSchema<unknown>;
  readonly handler: (args: unknown) => Promise<McpListResult>;
}

function captureSyncTool(fetch: ReadwiseFetch): Captured[] {
  const captured: Captured[] = [];
  const reg: ZodToolRegistrar = (name, _description, schema, handler) => {
    captured.push({
      name,
      schema: schema as ZodObjectSchema<unknown>,
      handler: handler as (args: unknown) => Promise<McpListResult>,
    });
  };
  registerReadwiseSyncTool(reg, { fetch });
  return captured;
}

async function callTool(tool: Captured, args: unknown): Promise<McpListResult> {
  const parsed = tool.schema.safeParse(args);
  if (!parsed.success) {
    throw new Error(parsed.error.message);
  }
  return tool.handler(parsed.data);
}

describe("the __nimbus_sync tool", () => {
  const saved = process.env["READWISE_TOKEN"];
  afterEach(() => {
    if (saved === undefined) {
      delete process.env["READWISE_TOKEN"];
    } else {
      process.env["READWISE_TOKEN"] = saved;
    }
  });

  test("registers exactly one tool, named by the SDK's SYNC_TOOL_NAME", () => {
    const tools = captureSyncTool(fakeReadwise({}).fetch);
    expect(tools.map((t) => t.name)).toEqual([SYNC_TOOL_NAME]);
    expect(SYNC_TOOL_NAME).toBe("__nimbus_sync");
  });

  test("answers with ONE text part holding JSON.stringify(response), token read at call time", async () => {
    const fake = fakeReadwise({ highlights: [[highlight(1)]] });
    const [tool] = captureSyncTool(fake.fetch);
    if (tool === undefined) throw new Error("no tool registered");
    process.env["READWISE_TOKEN"] = TOKEN;
    const result = await callTool(tool, { cursor: null, depth: "full", historyFloorMs: 0 });
    expect(result.content).toHaveLength(1);
    const part = result.content[0];
    expect(part?.type).toBe("text");
    const parsed = JSON.parse(part?.text ?? "") as SyncResponse;
    expect(part?.text).toBe(JSON.stringify(parsed));
    const ok = okOf(check(parsed));
    expect(ok.items.map((i) => i.externalId)).toEqual(["1"]);
    expect(fake.requests[0]?.headers["authorization"]).toBe(`Token ${TOKEN}`);
  });

  test("a blank READWISE_TOKEN answers unauthenticated without a request", async () => {
    const fake = fakeReadwise({ highlights: [[highlight(1)]] });
    const [tool] = captureSyncTool(fake.fetch);
    if (tool === undefined) throw new Error("no tool registered");
    process.env["READWISE_TOKEN"] = "  ";
    const result = await callTool(tool, { cursor: "anything", depth: "metadata_only" });
    expect(JSON.parse(result.content[0]?.text ?? "")).toEqual({ status: "unauthenticated" });
    expect(fake.requests).toHaveLength(0);
  });

  test("takes the SDK's SyncRequest and nothing looser", () => {
    const [tool] = captureSyncTool(fakeReadwise({}).fetch);
    if (tool === undefined) throw new Error("no tool registered");
    const ok = (args: unknown): boolean => tool.schema.safeParse(args).success;
    expect(ok({ cursor: null, depth: "full" })).toBe(true);
    expect(ok({ cursor: "c", depth: "summary", historyFloorMs: 1 })).toBe(true);
    expect(ok({ cursor: "c", depth: "metadata_only" })).toBe(true);
    expect(ok({ depth: "full" })).toBe(false);
    expect(ok({ cursor: 3, depth: "full" })).toBe(false);
    expect(ok({ cursor: null })).toBe(false);
    expect(ok({ cursor: null, depth: "everything" })).toBe(false);
    expect(ok({ cursor: null, depth: "full", historyFloorMs: "0" })).toBe(false);
  });
});

describe("a Retry-After date that names no real time", () => {
  test("is treated as unusable", async () => {
    const r = await respond(
      null,
      fakeReadwise({ override: status(429, { "Retry-After": "Mon, 99 Foo 2026 99:99:99 GMT" }) }),
    );
    expect(r).toStrictEqual({ status: "rate_limited" });
  });
});
