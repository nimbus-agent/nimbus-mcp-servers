/** Refusing characters the scan cannot trust, and splitting a manifest into its documents. */

import { refuse } from "./refusal.ts";

/** A document separator: `---`, optionally followed by spaces and a comment. */
const DOC_SEPARATOR = /^---(?: +(?:#.*)?)?$/;

/**
 * The BMP ranges go-yaml reads as plain printable content (inclusive), with the line and paragraph
 * separators U+2028/U+2029 (line breaks to go-yaml) and the BOM U+FEFF left out, and everything
 * from U+0080 to U+009F (C1 controls, NEL among them) and U+FFFE/U+FFFF.
 */
const PRINTABLE_RANGES: readonly (readonly [number, number])[] = [
  [0x0a, 0x0a],
  [0x20, 0x7e],
  [0xa0, 0x2027],
  [0x202a, 0xd7ff],
  [0xe000, 0xfefe],
  [0xff00, 0xfffd],
];

/**
 * How many UTF-16 units the character at `text[i]` takes if it is allowed, or 0 if it is not.
 * `codePointAt` returns the whole code point at a high surrogate that has its low half (an astral
 * character: allowed, 2 units) and the bare surrogate value otherwise, which no range holds, so a
 * lone surrogate of either kind is refused.
 */
function allowedUnitsAt(text: string, i: number): number {
  const cp = text.codePointAt(i) ?? 0;
  if (cp > 0xffff) return 2;
  if (PRINTABLE_RANGES.some(([from, to]) => cp >= from && cp <= to)) return 1;
  // CRLF is a line break; a lone CR is one to go-yaml and not to a reader that splits on LF.
  return cp === 0x0d && text.codePointAt(i + 1) === 0x0a ? 1 : 0;
}

/** The first character of `text` that go-yaml would not read as plain printable content. */
function firstBadCharacter(text: string): { index: number; code: number } | undefined {
  let i = 0;
  while (i < text.length) {
    const units = allowedUnitsAt(text, i);
    if (units === 0) return { index: i, code: text.codePointAt(i) ?? 0 };
    i += units;
  }
  return undefined;
}

export interface DocLine {
  readonly no: number;
  readonly text: string;
}

/** Split into documents on lines that are exactly `---`; refuse the other document-level markers. */
export function splitDocuments(text: string): DocLine[][] {
  const bad = firstBadCharacter(text);
  if (bad !== undefined) {
    const line = text.slice(0, bad.index).split("\n").length;
    throw new Error(
      `manifest refused (line ${String(line)}): character U+${bad.code
        .toString(16)
        .toUpperCase()
        .padStart(4, "0")} is not allowed (tabs, control characters, a BOM and Unicode line ` +
        "separators are refused)",
    );
  }
  const docs: DocLine[][] = [[]];
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i] ?? "";
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    const where = { doc: docs.length, line: i + 1 };
    if (line.startsWith("---")) {
      if (!DOC_SEPARATOR.test(line)) {
        refuse("a line starting with --- must be exactly ---", where);
      }
      docs.push([]);
      continue;
    }
    if (line.startsWith("...")) refuse("a document end marker (...) is not accepted", where);
    if (line.startsWith("%")) refuse("a directive (%) is not accepted", where);
    docs.at(-1)?.push({ no: i + 1, text: line });
  }
  return docs;
}
