import { describe, expect, test } from "bun:test";
import { compareCodeUnits } from "./compare-code-units.ts";

describe("compareCodeUnits", () => {
  test("orders by code unit: every capital before every small letter", () => {
    expect(["b", "a", "B", "é", "A"].sort(compareCodeUnits)).toEqual(["A", "B", "a", "b", "é"]);
  });

  test("two different strings never tie, although they look the same", () => {
    const composed = "\u00e9";
    const decomposed = "e\u0301";
    expect(compareCodeUnits(composed, decomposed)).toBe(1);
    expect(compareCodeUnits(decomposed, composed)).toBe(-1);
    expect(compareCodeUnits(composed, composed)).toBe(0);
  });
});
