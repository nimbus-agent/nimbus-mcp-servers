/** Vantage's page cursors, and how a list reply becomes a page of items. */

import type { CostListPage } from "../../../../shared/cost-kit.ts";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";

/** A page number the model may hand back: 1 to 999999, no sign, no leading zero. */
const PAGE_CURSOR = /^[1-9]\d{0,5}$/;

/** The documented maximum page size of GET /budgets and GET /anomaly_alerts. */
export const BUDGETS_PAGE_LIMIT = 1000;

/** A cursor (null, absent, or the previous `nextCursor`) as the page to request. */
export function pageFromCursor(cursor: string | null | undefined): number {
  if (cursor === undefined || cursor === null) {
    return 1;
  }
  if (!PAGE_CURSOR.test(cursor)) {
    throw new Error("cursor must be the nextCursor of a previous page (a page number)");
  }
  return Number(cursor);
}

/**
 * `{ items, nextCursor, skipped }` from a reply: each entry of `key`'s array through `map`, a null
 * from `map` counted in `skipped`, and the next page number when `links.next` is a non-empty string
 * (R5). The link itself is never fetched.
 */
export function mappedPageResult<T>(
  root: unknown,
  key: string,
  page: number,
  map: (raw: unknown) => T | null,
): ReturnType<typeof jsonResult> {
  const body = root !== null && typeof root === "object" ? (root as Record<string, unknown>) : {};
  const rows = body[key];
  const links = body["links"];
  const next =
    links !== null && typeof links === "object" ? (links as Record<string, unknown>)["next"] : null;
  const items: T[] = [];
  let skipped = 0;
  for (const raw of Array.isArray(rows) ? rows : []) {
    const item = map(raw);
    if (item === null) {
      skipped += 1;
    } else {
      items.push(item);
    }
  }
  const page_: CostListPage<T> = {
    items,
    nextCursor: typeof next === "string" && next !== "" ? String(page + 1) : null,
    skipped,
  };
  return jsonResult(page_);
}

/** `YYYY-MM-DD` of `ms` in UTC. */
export function utcDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}
