/**
 * issue-search: `github_issue_search`, a search of ONE repository's issues for one quoted text.
 *
 * Source: https://docs.github.com/en/rest/search/search#search-issues-and-pull-requests
 * (`GET /search/issues?q=&sort=updated&order=desc&per_page=`, which answers
 * `{total_count, incomplete_results, items}`) and
 * https://docs.github.com/en/search-github/getting-started-with-searching-on-github/understanding-the-search-syntax
 * (a quoted phrase is searched as text).
 *
 * The scope is the point of this tool. The caller's text may come from an untrusted source (a
 * version string in a bot's pull request), so it must never widen or change what is searched:
 * - the `repo:` and `is:` qualifiers are built only from the validated slug and the state enum;
 * - the text is always wrapped in double quotes, so a qualifier inside it (`repo:`, `org:`,
 *   `user:`, `is:pr`, `OR`, `-repo:`) is searched as literal text;
 * - a text that could end the quotes or smuggle a hidden character is refused at the schema: a
 *   double quote, a backslash, or any control or format character (`\p{Cc}` covers newlines and
 *   tabs, `\p{Cf}` the bidi overrides such as U+202E).
 */

import { z } from "zod";

/** The Search API's per-page cap is 100; a caller asking "is there an issue about X" needs far fewer. */
export const ISSUE_SEARCH_MAX_PER_PAGE = 30;
export const ISSUE_SEARCH_DEFAULT_PER_PAGE = 10;
export const ISSUE_SEARCH_TEXT_MAX = 100;

/** A character that could end the quoted phrase, escape it, or hide in it. */
const UNSAFE_SEARCH_TEXT = /["\\\p{Cc}\p{Cf}]/u;

/** The searched text: 1 to 100 characters, none of which can leave the quotes. */
export const issueSearchTextSchema = z
  .string()
  .min(1)
  .max(ISSUE_SEARCH_TEXT_MAX)
  .refine(
    (v) => !UNSAFE_SEARCH_TEXT.test(v),
    "text must not contain a double quote, a backslash, or a control or format character",
  );

export const issueSearchFields = {
  text: issueSearchTextSchema,
  state: z.enum(["open", "closed", "all"]).optional(),
  perPage: z.number().int().min(1).max(ISSUE_SEARCH_MAX_PER_PAGE).optional(),
};

export interface IssueSearchArgs {
  owner: string;
  repo: string;
  text: string;
  state?: "open" | "closed" | "all" | undefined;
  perPage?: number | undefined;
}

const STATE_QUALIFIER: Record<"open" | "closed" | "all", string> = {
  open: " is:open",
  closed: " is:closed",
  all: "",
};

/** `repo:<owner>/<repo> is:issue[ is:open| is:closed] "<text>"`. */
export function issueSearchQuery(p: IssueSearchArgs): string {
  return `repo:${p.owner}/${p.repo} is:issue${STATE_QUALIFIER[p.state ?? "open"]} "${p.text}"`;
}

/** The request path, relative to the API base. `q` is encoded with `encodeURIComponent`. */
export function issueSearchPath(p: IssueSearchArgs): string {
  const perPage = p.perPage ?? ISSUE_SEARCH_DEFAULT_PER_PAGE;
  return `/search/issues?q=${encodeURIComponent(issueSearchQuery(p))}&per_page=${String(perPage)}&sort=updated&order=desc`;
}

export interface IssueSearchItem {
  number: unknown;
  title: unknown;
  state: unknown;
  html_url: unknown;
  created_at: unknown;
  updated_at: unknown;
  comments: unknown;
  labels: string[];
}

export interface IssueSearchResult {
  total_count: unknown;
  incomplete_results: unknown;
  items: IssueSearchItem[];
}

function labelNames(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const l of raw) {
    if (typeof l === "string") out.push(l);
    else if (typeof l === "object" && l !== null) {
      const name = (l as { name?: unknown }).name;
      if (typeof name === "string") out.push(name);
    }
  }
  return out;
}

/**
 * Only the fields a caller needs. Issue bodies are never returned, and an item with a
 * `pull_request` key is dropped (`is:issue` should already exclude them). `total_count` is GitHub's
 * own count, so it can exceed the items returned.
 */
export function projectIssueSearch(raw: unknown): IssueSearchResult {
  const r = raw as { total_count?: unknown; incomplete_results?: unknown; items?: unknown } | null;
  if (r === null || typeof r !== "object" || !Array.isArray(r.items)) {
    throw new Error("GitHub returned no search result");
  }
  const items: IssueSearchItem[] = [];
  for (const it of r.items) {
    if (typeof it !== "object" || it === null || "pull_request" in it) continue;
    const i = it as Record<string, unknown>;
    items.push({
      number: i["number"],
      title: i["title"],
      state: i["state"],
      html_url: i["html_url"],
      created_at: i["created_at"],
      updated_at: i["updated_at"],
      comments: i["comments"],
      labels: labelNames(i["labels"]),
    });
  }
  return { total_count: r.total_count, incomplete_results: r.incomplete_results, items };
}
