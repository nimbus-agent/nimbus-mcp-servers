/** Confluence Cloud REST requests with the site's credentials. */

import {
  fetchAtlassianBasicAuthJsonText,
  normalizeRequiredSiteBaseUrl,
  requireTrimmedEnv,
} from "../../../../shared/atlassian-json-fetch.ts";
import { joinApiPath } from "../../../../shared/join-api-path.ts";

function wikiRoot(siteBase: string): string {
  const b = normalizeRequiredSiteBaseUrl(siteBase, "CONFLUENCE_BASE_URL is empty");
  return b.endsWith("/wiki") ? b : `${b}/wiki`;
}

function requireConfluenceConfig(): { wikiApi: string; email: string; token: string } {
  const baseRaw = requireTrimmedEnv("CONFLUENCE_BASE_URL", "CONFLUENCE_BASE_URL is not set");
  const email = requireTrimmedEnv("CONFLUENCE_EMAIL", "CONFLUENCE_EMAIL is not set");
  const token = requireTrimmedEnv("CONFLUENCE_API_TOKEN", "CONFLUENCE_API_TOKEN is not set");
  return {
    wikiApi: `${wikiRoot(baseRaw)}/rest/api`,
    email,
    token,
  };
}

export async function confFetch(
  path: string,
  init?: RequestInit,
): Promise<{ ok: boolean; status: number; text: string }> {
  const { wikiApi, email, token } = requireConfluenceConfig();
  const url = joinApiPath(wikiApi, path);
  return fetchAtlassianBasicAuthJsonText(url, email, token, init, "Confluence");
}
