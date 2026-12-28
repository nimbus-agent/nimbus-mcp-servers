import { describe, expect, test } from "bun:test";
import {
  asObj,
  at,
  isRecord,
  listAt,
  listOrEmpty,
  listOrListAt,
  mapList,
  pick,
  str,
  stringOrNull,
  strings,
  textAt,
  textOrNull,
} from "./json-reply.ts";

const NOT_AN_OBJECT = [null, undefined, [1], "x", 3, true];

describe("an object of a reply", () => {
  test("isRecord takes a plain object only", () => {
    expect(isRecord({ a: 1 })).toBe(true);
    for (const v of NOT_AN_OBJECT) expect(isRecord(v)).toBe(false);
  });

  test("asObj reads anything else as an empty object", () => {
    expect(asObj({ a: 1 })).toEqual({ a: 1 });
    for (const v of NOT_AN_OBJECT) expect(asObj(v)).toEqual({});
  });

  test("at walks a path, and a missing step ends it", () => {
    const reply = { data: { board: { id: 7 } } };
    expect(at(reply, ["data", "board", "id"])).toBe(7);
    expect(at(reply, ["data", "item", "id"])).toBeUndefined();
    expect(at(null, ["data"])).toBeUndefined();
    expect(at(reply, [])).toBe(reply);
  });

  test("pick keeps the named keys the object has", () => {
    expect(pick({ id: 1, name: "a", secret: "s" }, ["id", "name", "url"])).toEqual({
      id: 1,
      name: "a",
    });
    expect(pick("x", ["id"])).toEqual({});
  });
});

describe("a list of a reply", () => {
  test("listOrEmpty reads anything that is not a list as an empty one", () => {
    expect(listOrEmpty([1])).toEqual([1]);
    for (const v of [undefined, "ab", { length: 1 }]) expect(listOrEmpty(v)).toEqual([]);
  });

  test("listAt reads the list under a key, and never a bare list", () => {
    expect(listAt({ data: [1, 2] }, "data")).toEqual([1, 2]);
    for (const v of [{ data: "x" }, {}, null, "x", [1]]) expect(listAt(v, "data")).toEqual([]);
  });

  test("listOrListAt also takes a bare list", () => {
    expect(listOrListAt([1, 2], "items")).toEqual([1, 2]);
    expect(listOrListAt({ items: [3] }, "items")).toEqual([3]);
    for (const v of [{ items: null }, null, 7]) expect(listOrListAt(v, "items")).toEqual([]);
  });

  test("strings leaves out what is not a string, and keeps an empty one", () => {
    expect(strings(["a", 1, "", null, "b"])).toEqual(["a", "", "b"]);
    expect(strings("ab")).toEqual([]);
  });

  test("mapList counts the items it cannot read", () => {
    const even = (n: unknown): number | null => (typeof n === "number" && n % 2 === 0 ? n : null);
    expect(mapList([2, 3, 4, "x"], even)).toEqual({ items: [2, 4], skipped: 2 });
  });
});

describe("a text of a reply", () => {
  // Three rules that differ in what they make of an empty string, and of a missing value.
  test("an empty string is absent for textOrNull and str, and kept by stringOrNull", () => {
    expect([textOrNull("a"), str("a"), stringOrNull("a")]).toEqual(["a", "a", "a"]);
    expect([textOrNull(""), str(""), stringOrNull("")]).toEqual([null, undefined, ""]);
  });

  test("anything that is not a string is absent for all three", () => {
    for (const v of [undefined, null, 3, ["a"], { a: "a" }]) {
      expect([textOrNull(v), str(v), stringOrNull(v)]).toEqual([null, undefined, null]);
    }
  });

  test("textAt reads the text under a key", () => {
    expect(textAt({ name: "x" }, "name")).toBe("x");
    expect(textAt({ name: "" }, "name")).toBeNull();
    expect(textAt({}, "name")).toBeNull();
  });
});
