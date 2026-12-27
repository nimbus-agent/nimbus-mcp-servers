/** How a CloudZero list reply becomes the items of a page. */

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
