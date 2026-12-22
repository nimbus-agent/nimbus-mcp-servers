/** Reading one line of the supported YAML subset into its indent, key and value. */

import { refuse, type Where } from "./refusal.ts";

/** A `kind`/`apiVersion` value; the allowlist is the real check, this keeps the echo harmless. */
export const TYPE_TEXT = /^[A-Za-z][A-Za-z0-9./-]*$/;
/** Words (any case) that YAML 1.1 reads as a boolean or null rather than a string. */
const YAML11_WORDS = new Set(["y", "n", "yes", "no", "true", "false", "on", "off", "null"]);
/** The start of a block scalar header: `|` or `>` with the indentation and chomping indicators. */
const BLOCK_INDICATORS = /^[|>](?:[1-9][+-]?|[+-][1-9]?)?/;
/** What may follow the indicators: nothing, or spaces and then an optional comment. */
const BLOCK_TRAILER = /^(?: +(?:#.*)?)?$/;

/** Whether `v` is a whole block scalar header (indicators, then an optional comment). */
function isBlockHeader(v: string): boolean {
  const indicators = BLOCK_INDICATORS.exec(v);
  return indicators !== null && BLOCK_TRAILER.test(v.slice(indicators[0].length));
}
/** A value may not START with these: anchor, alias, tag, flow collection, reserved, directive. */
const FORBIDDEN_START = "&*!{[]},?@`%";

/** A scalar as it was written. */
type Scalar = { readonly t: "plain" | "quoted"; readonly text: string };

/** What follows a `key:` (or a `- `): nothing, a scalar, or a block scalar header. */
type Value = { readonly t: "empty" } | { readonly t: "block" } | Scalar;

export interface Lexed {
  readonly dashes: number;
  /** Column of the key (or of the last dash for a keyless `- |`). */
  readonly column: number;
  readonly key?: string;
  readonly keyQuoted: boolean;
  readonly value: Value;
}

/**
 * Read a quoted scalar that starts at `s[0]`. Returns its text and the index just past the closing
 * quote. Throws if it does not close on this line. Escapes are not interpreted: a double-quoted
 * scalar with a backslash keeps the backslash in `text`, which the four interpreted values then
 * refuse (an escape could spell a different kind or namespace than the one this reader sees).
 */
function readQuoted(s: string, where: Where): { text: string; end: number } {
  const quote = s[0];
  for (let i = 1; i < s.length; i++) {
    const c = s[i];
    if (quote === '"' && c === "\\") {
      i++;
      continue;
    }
    if (c === quote) {
      if (quote === "'" && s[i + 1] === "'") {
        i++;
        continue;
      }
      return { text: s.slice(1, i), end: i + 1 };
    }
  }
  return refuse("a quoted string must close on the line it opens on", where);
}

export function skipSpaces(s: string, from: number): number {
  let i = from;
  while (s[i] === " ") i++;
  return i;
}

/** Whether `s[i]` is a `:` that is a mapping indicator (followed by a space or the line end). */
function isIndicatorAt(s: string, i: number): boolean {
  return s[i] === ":" && (i + 1 === s.length || s[i + 1] === " ");
}

/**
 * `s` without its trailing spaces, in one backwards pass. Not `.replace(/ +$/, "")`: that regex
 * retries from every space of an interior run, so a value holding a quarter-million spaces before
 * a non-space took twelve seconds to scan (a manifest under the size cap could stall the connector).
 */
export function trimTrailingSpaces(s: string): string {
  let end = s.length;
  while (end > 0 && s.codePointAt(end - 1) === 0x20) end -= 1;
  return s.slice(0, end);
}

/**
 * The text after a `key:` or a `- `: refuse what cannot be read with certainty, strip a trailing
 * comment, and classify it. Applied to EVERY line at EVERY depth.
 */
function lexValue(raw: string, where: Where): Value {
  const v = raw.slice(skipSpaces(raw, 0));
  if (v === "" || v.startsWith("#")) return { t: "empty" };
  const first = v[0] ?? "";
  if (FORBIDDEN_START.includes(first)) {
    refuse(
      "anchors, aliases, tags, flow collections ({ } [ ]), JSON and reserved indicators are not accepted",
      where,
    );
  }
  if (v.startsWith("<<")) refuse("a merge key (<<) is not accepted", where);
  if (first === "|" || first === ">") {
    if (!isBlockHeader(v)) refuse("unreadable block scalar header", where);
    return { t: "block" };
  }
  if (first === '"' || first === "'") {
    const { text, end } = readQuoted(v, where);
    const after = v.slice(end);
    const trimmed = after.slice(skipSpaces(after, 0));
    // After the closing quote only spaces and a comment (separated by a space) may follow.
    if (trimmed !== "" && !(after.startsWith(" ") && trimmed.startsWith("#"))) {
      refuse("unexpected text after a quoted string", where);
    }
    return { t: "quoted", text };
  }
  if ((first === "-" || first === ":") && (v.length === 1 || v[1] === " ")) {
    refuse("a nested sequence or empty-key indicator on one line is not accepted", where);
  }
  const hash = v.indexOf(" #");
  const text = trimTrailingSpaces(hash === -1 ? v : v.slice(0, hash));
  if (text.endsWith(":") || text.includes(": ")) {
    refuse("a mapping indicator inside a value is not accepted", where);
  }
  return { t: "plain", text };
}

/** Index of the `:` that ends a plain key in `body`, or -1 when the line has no key. */
function plainKeyEnd(body: string): number {
  for (let i = 0; i < body.length; i++) {
    if (body[i] === "#" && (i === 0 || body[i - 1] === " ")) return -1;
    if (isIndicatorAt(body, i)) return i;
  }
  return -1;
}

/** Read one non-blank, non-comment line: dashes, key, value. */
export function lexLine(rest: string, indent: number, where: Where): Lexed {
  let body = rest;
  let column = indent;
  let dashes = 0;
  let dashColumn = indent;
  while (body === "-" || body.startsWith("- ")) {
    dashes++;
    dashColumn = column;
    const next = skipSpaces(body, 1);
    column += next;
    body = body.slice(next);
  }
  if (body === "") return { dashes, column: dashColumn, keyQuoted: false, value: { t: "empty" } };
  const first = body[0] ?? "";
  if (FORBIDDEN_START.includes(first)) {
    refuse(
      "anchors, aliases, tags, flow collections ({ } [ ]), JSON and reserved indicators are not accepted",
      where,
    );
  }
  if (body.startsWith("<<")) refuse("a merge key (<<) is not accepted", where);
  if (isIndicatorAt(body, 0)) refuse("an empty key is not accepted", where);
  if (first === "|" || first === ">") {
    if (dashes === 0) refuse("a block scalar needs a key or a list entry", where);
    // A bare `- |` is opened by the last dash: its content must be indented past that dash.
    return { dashes, column: dashColumn, keyQuoted: false, value: lexValue(body, where) };
  }
  if (first === '"' || first === "'") {
    const { text, end } = readQuoted(body, where);
    const afterQuote = skipSpaces(body, end);
    if (isIndicatorAt(body, afterQuote)) {
      return {
        dashes,
        column,
        key: text,
        keyQuoted: true,
        value: lexValue(body.slice(afterQuote + 1), where),
      };
    }
    return { dashes, column, keyQuoted: false, value: lexValue(body, where) };
  }
  const end = plainKeyEnd(body);
  if (end === -1) return { dashes, column, keyQuoted: false, value: lexValue(body, where) };
  return {
    dashes,
    column,
    key: body.slice(0, end),
    keyQuoted: false,
    value: lexValue(body.slice(end + 1), where),
  };
}

/** The text of a scalar one of the four interpreted values holds, or a refusal. */
export function interpreted(value: Value, field: string, shape: RegExp, where: Where): string {
  if (value.t !== "plain" && value.t !== "quoted") {
    refuse(`${field} must be a plain or simply quoted scalar`, where);
  }
  const { text } = value;
  if (!shape.test(text)) {
    refuse(`${field} has a value this scanner cannot read with certainty`, where);
  }
  if (value.t === "plain" && field.startsWith("metadata.")) {
    // YAML 1.1 reads these plain scalars as booleans, null or numbers; a quoted one is a string.
    if (YAML11_WORDS.has(text.toLowerCase()) || /^\d/.test(text)) {
      refuse(
        `${field}: a plain value YAML may read as a boolean or a number must be quoted`,
        where,
      );
    }
  }
  return text;
}
