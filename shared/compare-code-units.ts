/**
 * Order by UTF-16 code unit, the same on every machine. Not `localeCompare`: collation follows the
 * locale, and can call two different strings equal and leave them in either order.
 */
export function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}
