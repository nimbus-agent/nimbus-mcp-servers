/** Calls to Slack's Web API and the size limit on what is sent to it. */

import { guardedFetch } from "../../../../shared/guarded-fetch.ts";
import {
  mcpJsonResult as jsonResult,
  type McpListResult,
  requireProcessEnv,
} from "../../../../shared/mcp-tool-kit.ts";
import { asRecord } from "../../../../shared/search-filter.ts";

type SlackApiRecord = Record<string, unknown>;

export async function slackApi(
  token: string,
  method: string,
  body: Record<string, unknown>,
): Promise<{ ok: boolean; json: SlackApiRecord; text: string }> {
  // Every Slack Web API method is a POST, so guardedFetch refuses any 3xx: the token never follows
  // a redirect, and a hung request times out.
  const res = await guardedFetch("Slack", `https://slack.com/api/${method}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json; charset=utf-8",
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    return { ok: false, json: {}, text };
  }
  const json: SlackApiRecord = asRecord(parsed) ?? {};
  const okField = json["ok"];
  return { ok: okField === true && res.ok, json, text };
}

export async function slackInvokeJsonWithToken(
  token: string,
  method: string,
  body: Record<string, unknown>,
  errorLabel: string,
): Promise<McpListResult> {
  const res = await slackApi(token, method, body);
  if (!res.ok) {
    throw new Error(`${errorLabel}: ${res.text.slice(0, 400)}`);
  }
  return jsonResult(res.json);
}

export async function slackInvokeJson(
  method: string,
  body: Record<string, unknown>,
  errorLabel: string,
): Promise<McpListResult> {
  return slackInvokeJsonWithToken(
    requireProcessEnv("SLACK_USER_ACCESS_TOKEN"),
    method,
    body,
    errorLabel,
  );
}

/** Largest serialised `blocks` array / `view` object Slack accepts from this connector (16 KiB). */
export const SLACK_PAYLOAD_MAX_BYTES = 16 * 1024;

export function serialisedBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}
