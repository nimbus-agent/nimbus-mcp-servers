/** Bounding a list inside a reply: cut it at a maximum and say how many entries were left out. */

export function arrayOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** `items` capped at `max`, with `<key>NotShown` disclosing what was cut. */
export function capped(key: string, items: unknown[], max: number): Record<string, unknown> {
  return {
    [key]: items.slice(0, max),
    ...(items.length > max ? { [`${key}NotShown`]: items.length - max } : {}),
  };
}
