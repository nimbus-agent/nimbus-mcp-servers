/** Longest string an audit pre-state records for one vendor field, in UTF-16 code units. */
export const MAX_PRE_STATE_TEXT = 64;

/**
 * One pre-state field: the string capped at `max` characters, or `null` for an absent key or any
 * other type. Every connector's `capturePreState` uses it, so a field is always present and always
 * `string | null`, whatever the vendor sent.
 */
export function cappedString(value: unknown, max: number = MAX_PRE_STATE_TEXT): string | null {
  return typeof value === "string" ? value.slice(0, max) : null;
}
