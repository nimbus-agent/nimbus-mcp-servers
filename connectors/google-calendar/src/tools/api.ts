/** Calendar API requests and the paths they take. */

import { resolveUrlWithBase } from "../../../../shared/fetch-bearer-json.ts";
import { guardedFetch } from "../../../../shared/guarded-fetch.ts";
import { type RestFetchResult, toRestFetchResult } from "../../../../shared/rest-tool-kit.ts";

const CALENDAR_BASE = "https://www.googleapis.com/calendar/v3";
export const SERVICE_LABEL = "Google Calendar API";
export const TOKEN_ENV = "GOOGLE_OAUTH_ACCESS_TOKEN";
/** Upstream body characters quoted in an error. */
export const SNIPPET_MAX = 300;

/**
 * Every request, read or write, goes through `guardedFetch`: a write refuses any redirect (the
 * token never follows one, and a replayed write is not ours to decide), and a read follows only a
 * same-origin one.
 */
export async function calendarFetch(
  token: string,
  path: string,
  init?: RequestInit,
): Promise<RestFetchResult> {
  const url = resolveUrlWithBase(CALENDAR_BASE, path);
  const res = await guardedFetch(SERVICE_LABEL, url, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
  });
  return toRestFetchResult(res);
}
