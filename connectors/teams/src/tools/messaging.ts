/** Posting messages to channels and chats, and looking up a user. */

import { z } from "zod";
import { requireProcessEnv } from "../../../../shared/mcp-tool-kit.ts";
import { teamsBotSendActivity } from "../bot-send.ts";
import {
  graphListResult,
  postGraphMessage,
  TEAMS_ATTACHMENTS_MAX_BYTES,
  teamsPagedGraph,
} from "./graph.ts";
import type { TeamsRegistrars } from "./registrars.ts";

export function registerMessageTools(kit: TeamsRegistrars): void {
  const { registerWriteTool } = kit;

  const teamsMessagePostSchema = z.object({
    teamId: z.string().min(1),
    channelId: z.string().min(1),
    body: z.string().min(1),
    contentType: z.enum(["text", "html"]).optional(),
  });

  registerWriteTool(
    "teams_message_post",
    {
      mutates: "teams.message.post",
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "channel", value: `${p.teamId}/${p.channelId}` }),
    },
    "Post a message to a team channel.",
    teamsMessagePostSchema,
    async (parsed) => {
      const token = requireProcessEnv("MICROSOFT_OAUTH_ACCESS_TOKEN");
      const tid = encodeURIComponent(parsed.teamId);
      const cid = encodeURIComponent(parsed.channelId);
      const path = `/teams/${tid}/channels/${cid}/messages`;
      const r = await postGraphMessage(token, path, parsed.body, parsed.contentType);
      return graphListResult(r);
    },
  );

  const teamsMessagePostChatSchema = z.object({
    chatId: z.string().min(1),
    body: z.string().min(1),
    contentType: z.enum(["text", "html"]).optional(),
  });

  // A WRITE: it posts a message. It was registered as a read, which in standalone mode offered it
  // to every client with no consent prompt, scope check, budget or audit record.
  registerWriteTool(
    "teams_message_post_chat",
    {
      mutates: "teams.message.postChat",
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "chat", value: p.chatId }),
    },
    "Post a message to a chat.",
    teamsMessagePostChatSchema,
    async (parsed) => {
      const token = requireProcessEnv("MICROSOFT_OAUTH_ACCESS_TOKEN");
      const id = encodeURIComponent(parsed.chatId);
      const r = await postGraphMessage(
        token,
        `/chats/${id}/messages`,
        parsed.body,
        parsed.contentType,
      );
      return graphListResult(r);
    },
  );
}

export function registerUserAndChatTools(kit: TeamsRegistrars): void {
  const { reg, registerWriteTool } = kit;

  // --- ChatOps operational tools (Slice 5) -------------------------------------------------------
  // `teams_chat_post` uses bot app credentials (Bot Framework), distinct from the user Graph token.
  // Only `chatops/reply-dispatcher.ts` + `chatops/transport/` reference `teams_chat_post` (static D17).

  const teamsUserInfoSchema = z.object({ userId: z.string().min(1) });

  reg(
    "teams_user_info",
    "Fetch a Teams/AAD user (incl. mail/userPrincipalName) by id (ChatOps identity mapping).",
    teamsUserInfoSchema,
    async (parsed) => {
      const token = requireProcessEnv("MICROSOFT_OAUTH_ACCESS_TOKEN");
      const r = await teamsPagedGraph(
        token,
        undefined,
        `/users/${encodeURIComponent(parsed.userId)}`,
      );
      return graphListResult(r);
    },
  );

  const teamsChatPostSchema = z.object({
    conversationId: z.string().min(1),
    text: z.string().min(1),
    // Exactly one Adaptive Card, sent in the activity verbatim; at most 28 KiB serialised.
    attachments: z
      .array(
        z.object({
          contentType: z.literal("application/vnd.microsoft.card.adaptive"),
          content: z.record(z.string(), z.unknown()),
        }),
      )
      .length(1)
      .refine(
        (a) => new TextEncoder().encode(JSON.stringify(a)).length <= TEAMS_ATTACHMENTS_MAX_BYTES,
        { message: `attachments must serialise to at most ${TEAMS_ATTACHMENTS_MAX_BYTES} bytes` },
      )
      .optional(),
  });

  registerWriteTool(
    "teams_chat_post",
    {
      mutates: "teams.chat.post",
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "chat", value: p.conversationId }),
    },
    "Post an operational bot message to a Teams conversation (ChatOps reply surface; bot app creds).",
    teamsChatPostSchema,
    async (parsed) => {
      const r = await teamsBotSendActivity(parsed.conversationId, parsed.text, parsed.attachments);
      return graphListResult(r);
    },
  );
}
