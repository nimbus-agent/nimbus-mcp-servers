/** Microsoft Graph requests for Teams. */

import { resolveUrlWithBase } from "../../../../shared/fetch-bearer-json.ts";
import { guardedBearerJson } from "../../../../shared/guarded-bearer-json.ts";
import { type McpListResult, mcpJsonResultIfOk } from "../../../../shared/mcp-tool-kit.ts";

/** Largest serialised `attachments` array `teams_chat_post` accepts (28 KiB). */
export const TEAMS_ATTACHMENTS_MAX_BYTES = 28 * 1024;

const GRAPH = "https://graph.microsoft.com/v1.0";

async function graphRequest(
  token: string,
  pathOrUrl: string,
  init?: RequestInit,
): Promise<{ ok: boolean; status: number; json: unknown; text: string }> {
  const url = resolveUrlWithBase(GRAPH, pathOrUrl);
  return guardedBearerJson("Graph", url, token, init);
}

export async function teamsPagedGraph(
  token: string,
  nextLink: string | undefined,
  initialPath: string,
): Promise<{ ok: boolean; status: number; json: unknown; text: string }> {
  const path = nextLink !== undefined && nextLink !== "" ? nextLink : initialPath;
  return graphRequest(token, path);
}

export function graphListResult(r: {
  ok: boolean;
  status: number;
  json: unknown;
  text: string;
}): McpListResult {
  return mcpJsonResultIfOk("Graph", r, 200);
}

/** POST one message to a Graph `…/messages` collection — a team channel's or a chat's. */
export async function postGraphMessage(
  token: string,
  messagesPath: string,
  content: string,
  contentType: "text" | "html" = "text",
): Promise<{ ok: boolean; status: number; json: unknown; text: string }> {
  return graphRequest(token, messagesPath, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      body: {
        contentType: contentType === "html" ? "html" : "text",
        content,
      },
    }),
  });
}
