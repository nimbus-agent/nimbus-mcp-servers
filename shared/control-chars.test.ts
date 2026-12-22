import { describe, expect, test } from "bun:test";

import { hasControlChar } from "./control-chars.ts";

describe("hasControlChar", () => {
  test("finds every C0 control character and DEL, wherever it sits", () => {
    for (const code of [...Array.from({ length: 0x20 }, (_, i) => i), 0x7f]) {
      const c = String.fromCodePoint(code);
      for (const s of [c, `${c}ab`, `a${c}b`, `ab${c}`]) {
        expect({ code, found: hasControlChar(s) }).toEqual({ code, found: true });
      }
    }
  });

  test("lets every other character through, the neighbours of the ranges included", () => {
    for (const s of ["", " ", "~", "\u0080", "\u009f", "Café — 10:00", "🙂", "\ud83d"]) {
      expect({ s, found: hasControlChar(s) }).toEqual({ s, found: false });
    }
  });
});
