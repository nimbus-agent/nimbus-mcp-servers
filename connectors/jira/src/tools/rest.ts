/** Jira Cloud REST requests with the site's credentials, and the document format bodies take. */

import {
  normalizeRequiredSiteBaseUrl,
  requireTrimmedEnv,
} from "../../../../shared/atlassian-json-fetch.ts";
import { guardedFetch } from "../../../../shared/guarded-fetch.ts";
import { encodeBasicAuthHeader } from "../../../../shared/mcp-tool-kit.ts";

export function requireJiraConfig(): { baseUrl: string; email: string; token: string } {
  const baseRaw = requireTrimmedEnv("JIRA_BASE_URL", "JIRA_BASE_URL is not set");
  const email = requireTrimmedEnv("JIRA_EMAIL", "JIRA_EMAIL is not set");
  const token = requireTrimmedEnv("JIRA_API_TOKEN", "JIRA_API_TOKEN is not set");
  return {
    baseUrl: normalizeRequiredSiteBaseUrl(baseRaw, "JIRA_BASE_URL is empty"),
    email,
    token,
  };
}

/**
 * One request to the Jira site. Through `guardedFetch`: the Basic credential never follows a
 * redirect to another origin, a redirected write is refused rather than replayed, and a read
 * follows only a same-origin redirect. The headers are those `fetchAtlassianBasicAuthJsonText`
 * sends, and a plain-http base is still accepted as given.
 *
 * `read: true` is for a search sent as a POST: its redirect is refused like a write's, and the
 * refusal says that nothing was written.
 */
export async function jiraFetch(
  baseUrl: string,
  email: string,
  token: string,
  path: string,
  init?: RequestInit,
  options: { readonly read?: boolean } = {},
): Promise<{ ok: boolean; status: number; text: string }> {
  const relativePath = path.startsWith("/") ? path : `/${path}`;
  const url = `${baseUrl}${relativePath}`;
  const headers: Record<string, string> = {
    Accept: "application/json",
    Authorization: encodeBasicAuthHeader(email, token),
  };
  if (init?.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  const res = await guardedFetch(
    "Jira",
    url,
    { ...init, headers: { ...headers, ...(init?.headers as Record<string, string> | undefined) } },
    { requireSecureBase: false, ...(options.read === true ? { read: true } : {}) },
  );
  const text = await res.text();
  return { ok: res.ok, status: res.status, text };
}

export function plainToAdf(text: string): Record<string, unknown> {
  return {
    type: "doc",
    version: 1,
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text }],
      },
    ],
  };
}

export type JiraConfig = { baseUrl: string; email: string; token: string };

export type HttpText = { ok: boolean; status: number; text: string };

/** Atlassian's API gateway for JSM Operations. The host is fixed: it is never taken from an argument. */
/**
 * Jira Cloud's enhanced JQL search. Atlassian removed `POST /rest/api/3/search` (410 Gone); this
 * one pages by `nextPageToken`, has no `startAt` or `total`, and refuses an unbounded query.
 */
export const JQL_SEARCH_PATH = "/rest/api/3/search/jql";

/** A bounded default: the enhanced search refuses a query with no search restriction. */
export const DEFAULT_ISSUE_LIST_JQL = "updated >= -30d ORDER BY updated DESC";
