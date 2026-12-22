/** GitLab REST requests: the authenticated fetch, list URLs and paging. */

import { optionalBaseUrl } from "../../../../shared/env-json-api.ts";
import { guardedFetch } from "../../../../shared/guarded-fetch.ts";
import { requireProcessEnv } from "../../../../shared/mcp-tool-kit.ts";
import { type RestFetchResult, toRestFetchResult } from "../../../../shared/rest-tool-kit.ts";
import type { GitlabGet } from "../gitlab-files.ts";

export function apiBase(): string {
  return optionalBaseUrl("GITLAB_API_BASE_URL", "https://gitlab.com/api/v4");
}

export async function glFetch(
  token: string,
  path: string,
  init?: RequestInit,
): Promise<RestFetchResult> {
  const base = apiBase();
  const relativePath = path.startsWith("/") ? path : `/${path}`;
  const url = path.startsWith("http") ? path : `${base}${relativePath}`;
  const baseHeaders: Record<string, string> = { "PRIVATE-TOKEN": token };
  const mergedHeaders =
    init?.headers === undefined
      ? baseHeaders
      : { ...baseHeaders, ...(init.headers as Record<string, string>) };
  // guardedFetch: the PRIVATE-TOKEN header must never follow a redirect to another origin.
  const res = await guardedFetch(
    "GitLab",
    url,
    { ...init, headers: mergedHeaders },
    { requireSecureBase: false },
  );
  return toRestFetchResult(res);
}

/**
 * A list endpoint's URL with the query `setQuery` sets, parameters in that order. ABSOLUTE on
 * purpose: it already carries apiBase()'s `/api/v4`, and a relative path would let glFetch
 * re-prefix apiBase() → `/api/v4/api/v4/…`.
 */
export function listUrl(path: string, setQuery: (q: URLSearchParams) => void): string {
  const u = new URL(`${apiBase()}${path}`);
  setQuery(u.searchParams);
  return u.toString();
}

/** Paging as every list tool here sends it: `per_page` (default 30), then `page` when given. */
export function setPaging(
  q: URLSearchParams,
  paging: { readonly perPage?: number | undefined; readonly page?: number | undefined },
): void {
  q.set("per_page", String(paging.perPage ?? 30));
  if (paging.page !== undefined) {
    q.set("page", String(paging.page));
  }
}

/** Merge requests and issues take one list query: a state filter (default opened), then paging. */
export const stateListUrl =
  (collection: "merge_requests" | "issues") =>
  (parsed: {
    readonly projectPath: string;
    readonly state?: string | undefined;
    readonly perPage?: number | undefined;
    readonly page?: number | undefined;
  }): string =>
    listUrl(`/projects/${encodeURIComponent(parsed.projectPath)}/${collection}`, (q) => {
      q.set("state", parsed.state ?? "opened");
      setPaging(q, parsed);
    });

// -------------------------------------------------------------------------------------------
// Multi-file commit: gitlab_files_get (read), gitlab_commit_prepare (prepare), gitlab_commit_create
// -------------------------------------------------------------------------------------------

/** Bound GETs: the token is read at call time, before the first request. */
export const gitlabGet = (): GitlabGet => {
  const token = requireProcessEnv("GITLAB_PAT");
  return (path) => glFetch(token, path);
};
