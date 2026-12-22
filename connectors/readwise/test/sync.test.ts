/**
 * The `__nimbus_sync` walk: one Readwise page per call, highlights then books, threaded by an
 * extension-owned cursor. No response escapes validation: the only producers are `respond()` and the
 * tool tests, and both pass every response through `check()`, which asserts it passes the SDK's
 * `validateSyncResponse` and the gateway parser's extra rules, fits the size budget, and never
 * carries the token. (A per-test helper, not a global count, so a filtered run still passes.)
 */
import { describe, expect, test } from "bun:test";
import {
  decodeReadwiseCursor,
  encodeReadwiseCursor,
  READWISE_RESTING_CURSOR,
  READWISE_SYNC_MAX_PAGES,
} from "../src/sync.ts";
import {
  BASE,
  BOOKS_1,
  book,
  fakeReadwise,
  highlight,
  NOW,
  okOf,
  respond,
  TOKEN,
} from "./sync-fixtures.ts";

// ─── Cursor ───────────────────────────────────────────────────────────────────

describe("cursor", () => {
  test("the resting cursor is byte-identical to the one the gateway persisted", () => {
    // The gateway's pass1Cursor(): encodeNimbusJsonCursor("nimbus-readwise1:", { pass: 1 }),
    // whose payload is base64url JSON.
    expect(READWISE_RESTING_CURSOR).toBe("nimbus-readwise1:eyJwYXNzIjoxfQ");
    expect(READWISE_RESTING_CURSOR).toBe(
      `nimbus-readwise1:${Buffer.from('{"pass":1}', "utf8").toString("base64url")}`,
    );
  });

  test("a position round-trips through the cursor", () => {
    const c = encodeReadwiseCursor({ stream: "books", page: 3 });
    expect(c).toBe(
      `nimbus-readwise1:${Buffer.from('{"stream":"books","page":3}', "utf8").toString("base64url")}`,
    );
    expect(decodeReadwiseCursor(c)).toEqual({ stream: "books", page: 3 });
    expect(decodeReadwiseCursor(encodeReadwiseCursor({ stream: "highlights", page: 20 }))).toEqual({
      stream: "highlights",
      page: 20,
    });
  });

  const enc = (payload: unknown): string =>
    `nimbus-readwise1:${Buffer.from(JSON.stringify(payload), "utf8").toString("base64url")}`;
  const unrecognised: readonly [string, string | null][] = [
    ["null", null],
    ["empty", ""],
    ["garbage", "garbage"],
    ["the legacy resting cursor", READWISE_RESTING_CURSOR],
    ["the legacy cursor spelled as raw JSON", 'nimbus-readwise1:{"pass":1}'],
    ["a bare prefix", "nimbus-readwise1:"],
    ["another connector's prefix", "nimbus-raindrop1:eyJwYWdlIjoyfQ"],
    ["raw JSON position", 'nimbus-readwise1:{"stream":"books","page":3}'],
    ["an unknown stream", enc({ stream: "documents", page: 2 })],
    ["page 0", enc({ stream: "books", page: 0 })],
    ["a negative page", enc({ stream: "books", page: -1 })],
    ["a fractional page", enc({ stream: "books", page: 1.5 })],
    ["a string page", enc({ stream: "books", page: "2" })],
    ["a page past the cap", enc({ stream: "books", page: READWISE_SYNC_MAX_PAGES + 1 })],
    ["an extra key", enc({ stream: "books", page: 2, extra: true })],
    ["an extra key beside skip", enc({ stream: "books", page: 2, skip: 1, extra: true })],
    ["skip 0", enc({ stream: "books", page: 2, skip: 0 })],
    ["a negative skip", enc({ stream: "books", page: 2, skip: -1 })],
    ["a fractional skip", enc({ stream: "books", page: 2, skip: 1.5 })],
    ["a string skip", enc({ stream: "books", page: 2, skip: "1" })],
    ["skip before page", enc({ stream: "books", skip: 1, page: 2 })],
    ["an array payload", enc(["books", 2])],
    [
      "a payload that is not JSON",
      `nimbus-readwise1:${Buffer.from("{nope").toString("base64url")}`,
    ],
    ["non-canonical base64", `${enc({ stream: "books", page: 2 })}==`],
  ];

  for (const [name, cursor] of unrecognised) {
    test(`${name} is unrecognised and starts a full pass at highlights page 1`, async () => {
      expect(decodeReadwiseCursor(cursor)).toBeNull();
      const fake = fakeReadwise({ highlights: [[highlight(1)]] });
      const r = okOf(await respond(cursor, fake));
      expect(fake.requests.map((q) => [q.stream, q.page])).toEqual([["highlights", 1]]);
      expect(r.items.map((i) => i.externalId)).toEqual(["1"]);
    });
  }

  test("a mid-walk cursor is resumed where it points", async () => {
    const fake = fakeReadwise({ books: [[], [], [book(3)], [book(4)]] });
    const r = okOf(await respond(encodeReadwiseCursor({ stream: "books", page: 3 }), fake));
    expect(fake.requests.map((q) => [q.stream, q.page])).toEqual([["books", 3]]);
    expect(r.items.map((i) => i.externalId)).toEqual(["book/3"]);
    expect(r.cursor).toBe(encodeReadwiseCursor({ stream: "books", page: 4 }));
    expect(r.hasMore).toBe(true);
  });
});

// ─── Paging ───────────────────────────────────────────────────────────────────

describe("paging", () => {
  test("one GET per call, today's query shape and headers", async () => {
    const fake = fakeReadwise({ highlights: [[highlight(1)], [highlight(2)]] });
    const r = okOf(await respond(null, fake));
    expect(fake.requests).toHaveLength(1);
    expect(fake.requests[0]?.url).toBe(`${BASE}/api/v2/highlights/?page_size=1000&page=1`);
    expect(fake.requests[0]?.headers).toEqual({
      authorization: `Token ${TOKEN}`,
      accept: "application/json",
    });
    expect(r).toEqual({
      status: "ok",
      items: [
        {
          type: "highlight",
          externalId: "1",
          title: "highlight 1",
          bodyPreview: "highlight 1",
          url: null,
          canonicalUrl: null,
          modifiedAt: Date.parse("2024-03-02T08:00:00.000Z"),
          metadata: expect.any(Object),
        },
      ],
      cursor: encodeReadwiseCursor({ stream: "highlights", page: 2 }),
      hasMore: true,
    });
  });

  test("the books GET has the same shape", async () => {
    const fake = fakeReadwise({ books: [[book(1)]] });
    await respond(BOOKS_1, fake);
    expect(fake.requests[0]?.url).toBe(`${BASE}/api/v2/books/?page_size=1000&page=1`);
  });

  test("the last highlights page hands off to books page 1 in the response carrying its items", async () => {
    const fake = fakeReadwise({ highlights: [[highlight(1), highlight(2)]] });
    const r = okOf(await respond(null, fake));
    expect(r.items.map((i) => i.externalId)).toEqual(["1", "2"]);
    expect(r.cursor).toBe(BOOKS_1);
    expect(r.hasMore).toBe(true);
  });

  test("an empty highlights page ends the stream even when `next` is set", async () => {
    const fake = fakeReadwise({ highlights: [[]], endlessNext: true });
    const r = okOf(await respond(null, fake));
    expect(r).toEqual({ status: "ok", items: [], cursor: BOOKS_1, hasMore: true });
  });

  test("an empty-string `next` ends the stream", async () => {
    const fake = fakeReadwise({
      override: () => Response.json({ next: "", results: [highlight(1)] }),
    });
    const r = okOf(await respond(null, fake));
    expect(r.cursor).toBe(BOOKS_1);
  });

  test("highlights page 19 with more continues to page 20", async () => {
    const pages = Array.from({ length: 25 }, (_, i) => [highlight(i + 1)]);
    const fake = fakeReadwise({ highlights: pages });
    const r = okOf(await respond(encodeReadwiseCursor({ stream: "highlights", page: 19 }), fake));
    expect(r.items.map((i) => i.externalId)).toEqual(["19"]);
    expect(r.cursor).toBe(encodeReadwiseCursor({ stream: "highlights", page: 20 }));
    expect(r.hasMore).toBe(true);
  });

  test(`highlights page ${String(READWISE_SYNC_MAX_PAGES)} hands off to books even when more exist`, async () => {
    expect(READWISE_SYNC_MAX_PAGES).toBe(20);
    const pages = Array.from({ length: 25 }, (_, i) => [highlight(i + 1)]);
    const fake = fakeReadwise({ highlights: pages });
    const r = okOf(await respond(encodeReadwiseCursor({ stream: "highlights", page: 20 }), fake));
    expect(fake.requests.map((q) => [q.stream, q.page])).toEqual([["highlights", 20]]);
    expect(r.items.map((i) => i.externalId)).toEqual(["20"]);
    expect(r.cursor).toBe(BOOKS_1);
    expect(r.hasMore).toBe(true);
  });

  test("the last books page returns the resting cursor, byte-identical, and hasMore false", async () => {
    const fake = fakeReadwise({ books: [[book(1)]] });
    const r = okOf(await respond(BOOKS_1, fake));
    expect(r.items.map((i) => i.externalId)).toEqual(["book/1"]);
    expect(r.cursor).toBe("nimbus-readwise1:eyJwYXNzIjoxfQ");
    expect(r.hasMore).toBe(false);
  });

  test(`books page ${String(READWISE_SYNC_MAX_PAGES)} ends the pass even when more exist`, async () => {
    const pages = Array.from({ length: 25 }, (_, i) => [book(i + 1)]);
    const fake = fakeReadwise({ books: pages });
    const r = okOf(await respond(encodeReadwiseCursor({ stream: "books", page: 20 }), fake));
    expect(r.items.map((i) => i.externalId)).toEqual(["book/20"]);
    expect(r.cursor).toBe(READWISE_RESTING_CURSOR);
    expect(r.hasMore).toBe(false);
  });

  test("a whole pass, driven the way the gateway drives it, yields every item of both streams", async () => {
    const fake = fakeReadwise({
      highlights: [[highlight(1), highlight(2)], [highlight(3)]],
      books: [[book(1)], [book(2)], [book(3)]],
    });
    let cursor: string | null = null;
    const ids: string[] = [];
    for (let calls = 0; calls < 40; calls += 1) {
      const r = okOf(await respond(cursor, fake));
      ids.push(...r.items.map((i) => i.externalId));
      cursor = r.cursor;
      if (!r.hasMore) break;
    }
    expect(ids).toEqual(["1", "2", "3", "book/1", "book/2", "book/3"]);
    expect(cursor).toBe(READWISE_RESTING_CURSOR);
    expect(fake.requests.map((q) => `${q.stream}:${String(q.page)}`)).toEqual([
      "highlights:1",
      "highlights:2",
      "books:1",
      "books:2",
      "books:3",
    ]);
  });

  test("the next pass after the resting cursor starts again at highlights page 1", async () => {
    const fake = fakeReadwise({ highlights: [[highlight(1)]] });
    await respond(READWISE_RESTING_CURSOR, fake);
    expect(fake.requests.map((q) => [q.stream, q.page])).toEqual([["highlights", 1]]);
  });

  test("unmappable rows are skipped and a repeated id keeps its last row", async () => {
    const fake = fakeReadwise({
      highlights: [[highlight(1), { text: "no id" }, null, { ...highlight(1), text: "later" }]],
    });
    const r = okOf(await respond(null, fake));
    expect(r.items.map((i) => [i.externalId, i.title])).toEqual([["1", "later"]]);
  });

  test("an item with no timestamps falls back to the call's now", async () => {
    const fake = fakeReadwise({ highlights: [[{ id: 5, text: "t" }]] });
    const r = okOf(await respond(null, fake));
    expect(r.items[0]?.modifiedAt).toBe(NOW);
  });

  test("a body that is not a DRF envelope reads as an empty, final page", async () => {
    for (const body of [[], { count: 0, next: null }, "text", 7]) {
      const fake = fakeReadwise({ override: () => Response.json(body) });
      expect(await respond(null, fake)).toEqual({
        status: "ok",
        items: [],
        cursor: BOOKS_1,
        hasMore: true,
      });
    }
  });
});
