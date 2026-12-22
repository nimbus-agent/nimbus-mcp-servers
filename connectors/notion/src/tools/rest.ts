/** Notion API requests and the rich-text shape its bodies take. */

import { fetchJsonText } from "../../../../shared/fetch-json-text.ts";
import { joinApiPath } from "../../../../shared/join-api-path.ts";
import { requireProcessEnv } from "../../../../shared/mcp-tool-kit.ts";

const NOTION_VERSION = "2022-06-28";

const API = "https://api.notion.com/v1";

export async function notionFetch(
  path: string,
  init?: RequestInit,
): Promise<{ ok: boolean; status: number; text: string }> {
  const token = requireProcessEnv("NOTION_ACCESS_TOKEN");
  const url = joinApiPath(API, path);
  return fetchJsonText(
    url,
    { Authorization: `Bearer ${token}`, "Notion-Version": NOTION_VERSION },
    init,
    "Notion",
  );
}

export function richText(content: string): ReadonlyArray<Record<string, unknown>> {
  return [{ type: "text", text: { content: content.slice(0, 2000) } }];
}
