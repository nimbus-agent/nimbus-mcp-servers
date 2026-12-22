/** Bitbucket Cloud REST requests and repository paths. */

import { resolveUrlWithBase } from "../../../../shared/fetch-bearer-json.ts";
import { guardedFetch } from "../../../../shared/guarded-fetch.ts";
import {
  encodeBasicAuthHeader,
  type McpListResult,
  mcpJsonResultIfOk,
  requireProcessEnv,
} from "../../../../shared/mcp-tool-kit.ts";
import { type RestFetchResult, toRestFetchResult } from "../../../../shared/rest-tool-kit.ts";

export const LINE_NEEDS_PATH = "line requires path";

const BB_API = "https://api.bitbucket.org/2.0";

function basicAuthHeader(): string {
  const user = requireProcessEnv("BITBUCKET_USERNAME");
  const pass = requireProcessEnv("BITBUCKET_APP_PASSWORD");
  return encodeBasicAuthHeader(user, pass);
}

function splitRepoFull(full: string): { workspace: string; repoSlug: string } {
  const i = full.indexOf("/");
  if (i <= 0 || i === full.length - 1) {
    throw new Error("repoFull must be workspace/repo_slug");
  }
  return { workspace: full.slice(0, i), repoSlug: full.slice(i + 1) };
}

/** `/repositories/<workspace>/<repo_slug>` for a `workspace/repo_slug` full name, both encoded. */
export function repoPath(repoFull: string): string {
  const { workspace, repoSlug } = splitRepoFull(repoFull);
  return `/repositories/${encodeURIComponent(workspace)}/${encodeURIComponent(repoSlug)}`;
}

/**
 * One credentialed Bitbucket request. `path` is relative to {@link BB_API}, or an absolute URL —
 * the `next` link of an earlier page, which a paged tool takes back as its `page` ARGUMENT, so the
 * model chooses it. `resolveUrlWithBase` refuses an absolute URL on any other origin before
 * anything is sent: fetched as given, it would hand that host the username and app password.
 */
async function bbFetch(path: string, init?: RequestInit): Promise<RestFetchResult> {
  const url = resolveUrlWithBase(BB_API, path);
  const baseHeaders: Record<string, string> = {
    Authorization: basicAuthHeader(),
    Accept: "application/json",
  };
  const extra = init?.headers as Record<string, string> | undefined;
  const headers = extra === undefined ? baseHeaders : { ...baseHeaders, ...extra };
  // guardedFetch: the credential must never follow a redirect to another origin, and a write
  // that is redirected is refused rather than replayed.
  const res = await guardedFetch("Bitbucket", url, { ...init, headers });
  return toRestFetchResult(res);
}

/** A Bitbucket request answered as the tool result; Bitbucket's status and body on failure. */
export async function bbResult(path: string, init?: RequestInit): Promise<McpListResult> {
  const res = await bbFetch(path, init);
  return mcpJsonResultIfOk("Bitbucket", res);
}

/**
 * One page of a paged list: the `next` URL from an earlier response when the caller passes one
 * back, otherwise the first page — which `firstPage` builds only in that case.
 */
export async function bbPage(
  page: string | undefined,
  firstPage: () => string,
): Promise<McpListResult> {
  return bbResult(page?.startsWith("http") ? page : firstPage());
}
