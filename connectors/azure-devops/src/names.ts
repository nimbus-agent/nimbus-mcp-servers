/** What a text that goes into an address, a setting or one line of a ticket may hold. */

const FORBIDDEN_IN_PROJECT = /[\\/:*?"'<>;#${},+=[\]|]/;

function isControl(c: number): boolean {
  return c < 0x20 || (c >= 0x7f && c <= 0x9f) || c === 0x2028 || c === 0x2029;
}

const isLineBreakOrTab = (c: number): boolean => c === 0x09 || c === 0x0a || c === 0x0d;

const someCode = (text: string, test: (code: number) => boolean): boolean =>
  Array.from(text).some((char) => test(char.codePointAt(0) ?? 0));

/**
 * One line that says something: no control character, no line break, not only whitespace, and no
 * half of a surrogate pair, which no address can carry.
 */
export function isLine(text: string): boolean {
  return text.trim() !== "" && text.isWellFormed() && !someCode(text, isControl);
}

/** A longer text: a tab and line breaks are fine, other control characters are not. */
export function isLongText(text: string): boolean {
  return text.isWellFormed() && !someCode(text, (c) => isControl(c) && !isLineBreakOrTab(c));
}

/** `.` and `..` would be taken out of an address by any URL parser. */
const isDots = (text: string): boolean => text === "." || text === "..";

/** A project's name as Azure DevOps allows it: 1 to 64 characters, none of those it forbids. */
export function isProjectName(text: string): boolean {
  if (text.length > 64 || !isLine(text) || isDots(text)) return false;
  return !FORBIDDEN_IN_PROJECT.test(text);
}

export function isTypeName(text: string): boolean {
  return text.length <= 128 && isLine(text) && !isDots(text) && !/[\\/]/.test(text);
}
