/** Readers for a vendor's JSON reply: nothing is assumed about its shape, and nothing throws. */

import { asRecord } from "./search-filter.ts";

/** The value at `path` in `root`, or undefined when any step is missing. */
export function at(root: unknown, path: readonly string[]): unknown {
  let value: unknown = root;
  for (const key of path) value = asRecord(value)?.[key];
  return value;
}

/** Maps every item of a list, counting the ones `map` cannot read. */
export function mapList<T>(
  raws: readonly unknown[],
  map: (raw: unknown) => T | null,
): { items: T[]; skipped: number } {
  const items: T[] = [];
  let skipped = 0;
  for (const raw of raws) {
    const item = map(raw);
    if (item === null) skipped++;
    else items.push(item);
  }
  return { items, skipped };
}

/** The strings of a list; anything else in it is left out. */
export function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

/** `value` when it is a list, else an empty one. */
export function listOrEmpty(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

/** `source`'s own `keys`, those it has. */
export function pick(source: unknown, keys: readonly string[]): Record<string, unknown> {
  const from = asRecord(source) ?? {};
  return Object.fromEntries(keys.filter((k) => from[k] !== undefined).map((k) => [k, from[k]]));
}
