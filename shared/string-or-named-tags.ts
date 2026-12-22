/** Search text for tags that a vendor sends as bare strings or as `{ name }` objects. */

import { asObjectish } from "./search-filter.ts";

/** The names in `row.tags`, space-joined; `""` when it is absent or not an array. */
export function stringOrNamedTagsText(row: Record<string, unknown>): string {
  const tags = row["tags"];
  if (!Array.isArray(tags)) {
    return "";
  }
  const names: string[] = [];
  for (const t of tags) {
    if (typeof t === "string") {
      names.push(t);
    } else {
      const name = asObjectish(t)?.["name"];
      if (typeof name === "string") names.push(name);
    }
  }
  return names.join(" ");
}
