/** Whether `s` holds a C0 control character (U+0000 to U+001F) or DEL (U+007F). */
export function hasControlChar(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.codePointAt(i) ?? 0;
    if (c < 0x20 || c === 0x7f) return true;
  }
  return false;
}
