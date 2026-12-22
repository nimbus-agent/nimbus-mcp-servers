import { describe, expect, test } from "bun:test";
import { arrayOf, capped } from "./capped-list.ts";

describe("capped lists", () => {
  test("a list at the maximum is shown whole, with nothing said about a cut", () => {
    expect(capped("rules", [1, 2], 2)).toEqual({ rules: [1, 2] });
  });

  test("a longer list is cut and the number left out is disclosed", () => {
    expect(capped("rules", [1, 2, 3, 4], 2)).toEqual({ rules: [1, 2], rulesNotShown: 2 });
  });

  test("anything that is not an array reads as an empty one", () => {
    expect([arrayOf(undefined), arrayOf("ab"), arrayOf({ length: 1 })]).toEqual([[], [], []]);
    expect(arrayOf([1])).toEqual([1]);
  });
});
