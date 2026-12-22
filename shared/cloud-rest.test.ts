import { describe, expect, test } from "bun:test";
import {
  type BearerToken,
  bearerTokenCache,
  jsonRecord,
  oauthErrorCode,
  parseJsonBody,
  strictQuery,
  withDeadline,
} from "./cloud-rest.ts";

/** A cache over a settable clock, counting how often a token is obtained. */
function cacheOf(expiresAt: number | null) {
  const clock = { now: 0 };
  const obtained: number[] = [];
  const cache = bearerTokenCache(
    () => clock.now,
    async (nowMs): Promise<BearerToken> => {
      obtained.push(nowMs);
      return { value: `tok-${String(obtained.length)}`, expiresAt };
    },
  );
  return { cache, clock, obtained };
}

describe("bearerTokenCache", () => {
  test("reuses a token until 60 s before it expires", async () => {
    const { cache, clock, obtained } = cacheOf(100_000);
    expect(await cache.token()).toBe("tok-1");
    clock.now = 39_999;
    expect(await cache.token()).toBe("tok-1");
    clock.now = 40_000;
    expect(await cache.token()).toBe("tok-2");
    expect(obtained).toEqual([0, 40_000]);
  });

  test("uses a token with no expiry once", async () => {
    const { cache } = cacheOf(null);
    expect(await cache.token()).toBe("tok-1");
    expect(await cache.token()).toBe("tok-2");
  });

  test("obtains a new token after a drop", async () => {
    const { cache } = cacheOf(1_000_000);
    expect(await cache.token()).toBe("tok-1");
    cache.drop();
    expect(await cache.token()).toBe("tok-2");
  });
});

describe("withDeadline", () => {
  test("answers with the work's result, and with its failure", async () => {
    expect(await withDeadline(async () => 7, 1000, "late")).toBe(7);
    await expect(
      withDeadline(async () => Promise.reject(new Error("broke")), 1000, "late"),
    ).rejects.toThrow("broke");
  });

  test("abandons work that does not answer in time", async () => {
    await expect(withDeadline(() => new Promise(() => {}), 5, "too slow")).rejects.toThrow(
      "too slow",
    );
  });
});

describe("the reply readers", () => {
  test("jsonRecord keeps only a plain object", () => {
    expect(jsonRecord({ a: 1 })).toEqual({ a: 1 });
    for (const v of [null, undefined, [1], "x", 3]) expect(jsonRecord(v)).toEqual({});
  });

  test("parseJsonBody is null for a blank or non-JSON body", () => {
    expect(parseJsonBody('{"a":"é"}')).toEqual({ a: "é" });
    expect(parseJsonBody("  ")).toBeNull();
    expect(parseJsonBody("<html>")).toBeNull();
  });

  test("oauthErrorCode quotes a plain code and nothing else", async () => {
    const code = (body: string) => oauthErrorCode(new Response(body));
    expect(await code('{"error":"invalid_grant"}')).toBe(" invalid_grant");
    expect(await code('{"error":"two words"}')).toBe("");
    expect(await code(`{"error":"${"a".repeat(65)}"}`)).toBe("");
    expect(await code('{"error":5}')).toBe("");
    expect(await code("not json")).toBe("");
  });
});

describe("strictQuery", () => {
  const KEY = /^\$?[a-z-]+$/;

  test("sends keys as written and encodes every value", () => {
    expect(strictQuery({ $top: "5", "api-version": "a&b=c d" }, KEY, "X")).toBe(
      "$top=5&api-version=a%26b%3Dc%20d",
    );
    expect(strictQuery({}, KEY, "X")).toBe("");
  });

  test("refuses a key that is not a plain name, naming the API", () => {
    expect(() => strictQuery({ "a&b": "1" }, KEY, "X")).toThrow(
      "X query key is not a plain name: a&b",
    );
  });
});
