/** A character a reader cannot see: C0 and C1 controls but tab and line breaks, and bidi overrides. */
function isHidden(c: number): boolean {
  if (c === 0x09 || c === 0x0a || c === 0x0d) return false;
  if (c < 0x20 || (c >= 0x7f && c <= 0x9f)) return true;
  return (c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069);
}

const UNICODE_ESCAPE = String.raw`\u`;

/**
 * `s` with every hidden character written as `\uXXXX`. In JSON text that is the same value to a
 * parser, so only a reader of the raw text sees a difference.
 */
export function showHiddenChars(s: string): string {
  let out = "";
  let from = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.codePointAt(i) ?? 0;
    if (!isHidden(c)) continue;
    out += `${s.slice(from, i)}${UNICODE_ESCAPE}${c.toString(16).padStart(4, "0")}`;
    from = i + 1;
  }
  return from === 0 ? s : out + s.slice(from);
}

/** Whether `s` holds a C0 control character (U+0000 to U+001F) or DEL (U+007F). */
export function hasControlChar(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.codePointAt(i) ?? 0;
    if (c < 0x20 || c === 0x7f) return true;
  }
  return false;
}
