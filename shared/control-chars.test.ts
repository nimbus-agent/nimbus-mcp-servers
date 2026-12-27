import { describe, expect, test } from "bun:test";

import { hasControlChar, showHiddenChars } from "./control-chars.ts";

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

describe("showHiddenChars", () => {
  test("writes hidden characters as escapes and keeps tabs, line breaks and every script", () => {
    const hidden = String.fromCodePoint(0x1b, 0, 7, 0x85, 0x202e, 0x2066);
    expect(showHiddenChars(`a${hidden}b`)).toBe("a\\u001b\\u0000\\u0007\\u0085\\u202e\\u2066b");
    const plain = "a\tb\r\nשלום Café 🙂";
    expect(showHiddenChars(plain)).toBe(plain);
  });

  test("leaves surrogate pairs and lone surrogates beside a hidden character whole", () => {
    const override = String.fromCodePoint(0x202e);
    for (const c of ["\u{1f642}", "\u{10ffff}", "\ud83d", "\udc00"]) {
      expect(showHiddenChars(`${c}${override}${c}`)).toBe(`${c}\\u202e${c}`);
    }
    expect(showHiddenChars("")).toBe("");
    expect(showHiddenChars(override.repeat(3))).toBe("\\u202e".repeat(3));
  });

  test("JSON text still parses to the same value", () => {
    const value = { t: `x\\${String.fromCodePoint(0x202e, 0x7f)}y` };
    const shown = showHiddenChars(JSON.stringify(value));
    expect(shown).toContain("\\u202e");
    expect(JSON.parse(shown)).toEqual(value);
  });
});
