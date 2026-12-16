import { describe, expect, it } from "bun:test";
import { cappedString, MAX_PRE_STATE_TEXT } from "./pre-state.ts";

describe("cappedString", () => {
  it("is null for an absent key or any non-string", () => {
    for (const v of [undefined, null, 3, true, {}, []]) expect(cappedString(v)).toBeNull();
  });

  it("keeps a string up to 64 characters and cuts the rest", () => {
    expect(MAX_PRE_STATE_TEXT).toBe(64);
    expect(cappedString("open")).toBe("open");
    expect(cappedString("x".repeat(64))).toBe("x".repeat(64));
    expect(cappedString("x".repeat(65))).toBe("x".repeat(64));
  });

  it("takes its own cap", () => {
    expect(cappedString("y".repeat(600), 500)).toBe("y".repeat(500));
  });
});
