/** Readers for a vendor's JSON reply: nothing is assumed about its shape, and nothing throws. */

import { asRecord } from "./search-filter.ts";

export type Obj = Record<string, unknown>;

/** A non-null, non-array object. */
export function isRecord(v: unknown): v is Obj {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/** `v` when it is a plain object, else `{}`, so a missing or malformed member reads as absent. */
export function asObj(v: unknown): Obj {
  return isRecord(v) ? v : {};
}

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
export function listOrEmpty(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** The list under `key` of a reply's envelope (`{ data: [...] }`), else an empty one. */
export function listAt(root: unknown, key: string): unknown[] {
  return listOrEmpty(asRecord(root)?.[key]);
}

/** For an endpoint that answers with a bare list or with `{ [key]: [...] }`. */
export function listOrListAt(root: unknown, key: string): unknown[] {
  return Array.isArray(root) ? root : listAt(root, key);
}

/** A non-empty string, else null. */
export function textOrNull(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/** A string, the empty one included, else null. */
export function stringOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** `v` when it is a non-empty string, else undefined. */
export function str(v: unknown): string | undefined {
  return typeof v === "string" && v !== "" ? v : undefined;
}

/** `row[key]` when it is a non-empty string, else null. */
export function textAt(row: Record<string, unknown>, key: string): string | null {
  return textOrNull(row[key]);
}

/** `source`'s own `keys`, those it has. */
export function pick(source: unknown, keys: readonly string[]): Record<string, unknown> {
  const from = asRecord(source) ?? {};
  return Object.fromEntries(keys.filter((k) => from[k] !== undefined).map((k) => [k, from[k]]));
}
