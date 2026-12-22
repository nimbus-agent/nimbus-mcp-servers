/** Posting messages: to channels, to direct messages and through chat.postMessage. */

import { z } from "zod";
import {
  mcpJsonResult as jsonResult,
  putOptionalNonEmptyString,
  requireProcessEnv,
} from "../../../../shared/mcp-tool-kit.ts";
import { asRecord } from "../../../../shared/search-filter.ts";
import type { SlackRegistrars } from "./registrars.ts";
import {
  SLACK_PAYLOAD_MAX_BYTES,
  serialisedBytes,
  slackApi,
  slackInvokeJson,
  slackInvokeJsonWithToken,
} from "./web-api.ts";

export function registerMessageTools(kit: SlackRegistrars): void {
  const { registerWriteTool } = kit;

  const slackMessagePostSchema = z.object({
    channel: z.string().min(1),
    text: z.string().min(1),
    thread_ts: z.string().optional(),
  });

  registerWriteTool(
    "slack_message_post",
    {
      mutates: "slack.message.post",
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "channel", value: p.channel }),
    },
    "Post a message to a channel.",
    slackMessagePostSchema,
    async (parsed) => {
      const body: Record<string, unknown> = {
        channel: parsed.channel,
        text: parsed.text,
      };
      putOptionalNonEmptyString(body, "thread_ts", parsed.thread_ts);
      return slackInvokeJson("chat.postMessage", body, "Slack chat.postMessage");
    },
  );

  const slackMessagePostDmSchema = z.object({
    user_ids: z.string().min(1),
    text: z.string().min(1),
  });

  // A WRITE: it sends a message. It was registered as a read, which in standalone mode offered it
  // to every client with no consent prompt, scope check, budget or audit record.
  registerWriteTool(
    "slack_message_post_dm",
    {
      mutates: "slack.message.post",
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "user", value: p.user_ids }),
    },
    "Open or find a DM with user id(s) and send a message.",
    slackMessagePostDmSchema,
    async (parsed) => {
      const token = requireProcessEnv("SLACK_USER_ACCESS_TOKEN");
      const open = await slackApi(token, "conversations.open", {
        users: parsed.user_ids,
        return_im: true,
      });
      if (!open.ok) {
        throw new Error(`Slack conversations.open: ${open.text.slice(0, 400)}`);
      }
      const chRec = asRecord(open.json["channel"]);
      const channelId = chRec !== undefined && typeof chRec["id"] === "string" ? chRec["id"] : "";
      if (channelId === "") {
        throw new Error("Slack conversations.open: missing channel id");
      }
      const post = await slackApi(token, "chat.postMessage", {
        channel: channelId,
        text: parsed.text,
      });
      if (!post.ok) {
        throw new Error(`Slack chat.postMessage (dm): ${post.text.slice(0, 400)}`);
      }
      return jsonResult({ open: open.json, post: post.json });
    },
  );
}

export function registerChatPostTools(kit: SlackRegistrars): void {
  const { registerWriteTool } = kit;

  const slackChatPostSchema = z.object({
    channel: z.string().min(1),
    text: z.string().min(1),
    // Block Kit blocks, sent to Slack verbatim beside `text` (which stays the notification fallback).
    blocks: z
      .array(z.looseObject({ type: z.string() }))
      .min(1)
      .max(50)
      .refine((b) => serialisedBytes(b) <= SLACK_PAYLOAD_MAX_BYTES, {
        message: `blocks must serialise to at most ${SLACK_PAYLOAD_MAX_BYTES} bytes`,
      })
      .optional(),
  });

  registerWriteTool(
    "slack_chat_post",
    {
      mutates: "slack.chat.post",
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "channel", value: p.channel }),
    },
    "Post an operational bot message to a channel (ChatOps reply surface; bot token).",
    slackChatPostSchema,
    async (parsed) => {
      const body: Record<string, unknown> = { channel: parsed.channel, text: parsed.text };
      if (parsed.blocks !== undefined) {
        body["blocks"] = parsed.blocks;
      }
      return slackInvokeJsonWithToken(
        requireProcessEnv("SLACK_BOT_TOKEN"),
        "chat.postMessage",
        body,
        "Slack chat.postMessage",
      );
    },
  );
}
