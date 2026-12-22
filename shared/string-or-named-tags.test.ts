import { describe, expect, test } from "bun:test";
import { stringOrNamedTagsText } from "./string-or-named-tags.ts";

describe("stringOrNamedTagsText", () => {
  test("joins bare strings and named objects in order, keeping empty names", () => {
    expect(stringOrNamedTagsText({ tags: ["a", { name: "b" }, "", { name: "" }, "c"] })).toBe(
      "a b   c",
    );
  });

  test("skips entries that carry no string name", () => {
    expect(stringOrNamedTagsText({ tags: [null, 3, {}, { name: 4 }, ["x"], "é"] })).toBe("é");
  });

  test("tags that are absent or not an array are no text", () => {
    expect([stringOrNamedTagsText({}), stringOrNamedTagsText({ tags: "a" })]).toEqual(["", ""]);
  });
});
