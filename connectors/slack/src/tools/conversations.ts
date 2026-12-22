/** Reading conversations: channels, threads, direct messages and search. */

import { z } from "zod";
import { putOptionalBoolean, putOptionalNonEmptyString } from "../../../../shared/mcp-tool-kit.ts";
import type { SlackRegistrars } from "./registrars.ts";
import { slackInvokeJson } from "./web-api.ts";

const slackConversationsHistorySchema = z.object({
  channel: z.string().min(1),
  limit: z.number().int().min(1).max(200).optional(),
  cursor: z.string().optional(),
  oldest: z.string().optional(),
  inclusive: z.boolean().optional(),
});

type SlackConversationsHistoryParsed = z.infer<typeof slackConversationsHistorySchema>;

function buildConversationsHistoryBody(
  parsed: SlackConversationsHistoryParsed,
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    channel: parsed.channel,
    limit: parsed.limit ?? 50,
  };
  putOptionalNonEmptyString(body, "cursor", parsed.cursor);
  putOptionalNonEmptyString(body, "oldest", parsed.oldest);
  putOptionalBoolean(body, "inclusive", parsed.inclusive);
  return body;
}

export function registerConversationTools(kit: SlackRegistrars): void {
  const { reg } = kit;

  const slackChannelListSchema = z.object({
    types: z.string().optional(),
    limit: z.number().int().min(1).max(200).optional(),
    cursor: z.string().optional(),
  });

  reg(
    "slack_channel_list",
    "List channels the user is a member of (public, private, mpim, im).",
    slackChannelListSchema,
    async (parsed) => {
      const body: Record<string, unknown> = {
        types: parsed.types ?? "public_channel,private_channel,mpim,im",
        limit: parsed.limit ?? 200,
        exclude_archived: true,
      };
      putOptionalNonEmptyString(body, "cursor", parsed.cursor);
      return slackInvokeJson("conversations.list", body, "Slack conversations.list");
    },
  );

  reg(
    "slack_channel_history",
    "Fetch message history for a channel, DM, or mpim.",
    slackConversationsHistorySchema,
    async (parsed) =>
      slackInvokeJson(
        "conversations.history",
        buildConversationsHistoryBody(parsed),
        "Slack conversations.history",
      ),
  );

  const slackThreadRepliesSchema = z.object({
    channel: z.string().min(1),
    ts: z.string().min(1),
    limit: z.number().int().min(1).max(200).optional(),
    cursor: z.string().optional(),
  });

  reg(
    "slack_thread_replies",
    "Fetch replies in a thread (channel + thread parent ts).",
    slackThreadRepliesSchema,
    async (parsed) => {
      const body: Record<string, unknown> = {
        channel: parsed.channel,
        ts: parsed.ts,
        limit: parsed.limit ?? 50,
      };
      putOptionalNonEmptyString(body, "cursor", parsed.cursor);
      return slackInvokeJson("conversations.replies", body, "Slack conversations.replies");
    },
  );

  const slackDmListSchema = z.object({
    limit: z.number().int().min(1).max(200).optional(),
    cursor: z.string().optional(),
  });

  reg(
    "slack_dm_list",
    "List direct message conversations (im + mpim).",
    slackDmListSchema,
    async (parsed) => {
      const body: Record<string, unknown> = {
        types: "im,mpim",
        limit: parsed.limit ?? 200,
        exclude_archived: true,
      };
      putOptionalNonEmptyString(body, "cursor", parsed.cursor);
      return slackInvokeJson("conversations.list", body, "Slack dm list");
    },
  );

  reg(
    "slack_dm_history",
    "Fetch DM / mpim history (same as channel history; convenience alias).",
    slackConversationsHistorySchema,
    async (parsed) =>
      slackInvokeJson(
        "conversations.history",
        buildConversationsHistoryBody(parsed),
        "Slack dm history",
      ),
  );
}

export function registerSearchTools(kit: SlackRegistrars): void {
  const { reg } = kit;

  const slackSearchSchema = z.object({
    query: z.string().min(1),
    count: z.number().int().min(1).max(100).optional(),
    page: z.number().int().min(1).optional(),
    sort: z.enum(["timestamp", "score"]).optional(),
    sort_dir: z.enum(["asc", "desc"]).optional(),
  });

  reg("slack_search", "Search messages (workspace search).", slackSearchSchema, async (parsed) => {
    const body: Record<string, unknown> = {
      query: parsed.query,
      count: parsed.count ?? 20,
      page: parsed.page ?? 1,
    };
    if (parsed.sort !== undefined) {
      body["sort"] = parsed.sort;
    }
    if (parsed.sort_dir !== undefined) {
      body["sort_dir"] = parsed.sort_dir;
    }
    return slackInvokeJson("search.messages", body, "Slack search.messages");
  });
}
