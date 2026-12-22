/** Listing teams, channels, chats and their messages. */

import { z } from "zod";
import { requireProcessEnv } from "../../../../shared/mcp-tool-kit.ts";
import { graphListResult, teamsPagedGraph } from "./graph.ts";
import type { TeamsRegistrars } from "./registrars.ts";

export function registerReadTools(kit: TeamsRegistrars): void {
  const { reg } = kit;

  const teamsTeamListSchema = z.object({
    top: z.number().int().min(1).max(100).optional(),
    nextLink: z.url().optional(),
  });

  reg(
    "teams_team_list",
    "List Microsoft Teams the signed-in user has joined (pagination via nextLink).",
    teamsTeamListSchema,
    async (parsed) => {
      const token = requireProcessEnv("MICROSOFT_OAUTH_ACCESS_TOKEN");
      const initial = `/me/joinedTeams?$top=${String(parsed.top ?? 50)}`;
      const r = await teamsPagedGraph(token, parsed.nextLink, initial);
      return graphListResult(r);
    },
  );

  const teamsChannelListSchema = z.object({
    teamId: z.string().min(1),
    top: z.number().int().min(1).max(100).optional(),
    nextLink: z.url().optional(),
  });

  reg(
    "teams_channel_list",
    "List channels in a team (standard + private the app can read).",
    teamsChannelListSchema,
    async (parsed) => {
      const token = requireProcessEnv("MICROSOFT_OAUTH_ACCESS_TOKEN");
      const tid = encodeURIComponent(parsed.teamId);
      const initial = `/teams/${tid}/channels?$top=${String(parsed.top ?? 50)}`;
      const r = await teamsPagedGraph(token, parsed.nextLink, initial);
      return graphListResult(r);
    },
  );

  const teamsChannelMessagesSchema = z.object({
    teamId: z.string().min(1),
    channelId: z.string().min(1),
    top: z.number().int().min(1).max(50).optional(),
    nextLink: z.url().optional(),
  });

  reg(
    "teams_channel_messages",
    "List recent messages in a team channel (not delta; for interactive reads).",
    teamsChannelMessagesSchema,
    async (parsed) => {
      const token = requireProcessEnv("MICROSOFT_OAUTH_ACCESS_TOKEN");
      const tid = encodeURIComponent(parsed.teamId);
      const cid = encodeURIComponent(parsed.channelId);
      const initial = `/teams/${tid}/channels/${cid}/messages?$top=${String(parsed.top ?? 25)}`;
      const r = await teamsPagedGraph(token, parsed.nextLink, initial);
      return graphListResult(r);
    },
  );

  const teamsChatListSchema = z.object({
    top: z.number().int().min(1).max(50).optional(),
    nextLink: z.url().optional(),
  });

  reg(
    "teams_chat_list",
    "List 1:1 and group chats for the signed-in user.",
    teamsChatListSchema,
    async (parsed) => {
      const token = requireProcessEnv("MICROSOFT_OAUTH_ACCESS_TOKEN");
      const initial = `/me/chats?$top=${String(parsed.top ?? 25)}`;
      const r = await teamsPagedGraph(token, parsed.nextLink, initial);
      return graphListResult(r);
    },
  );

  const teamsChatMessagesSchema = z.object({
    chatId: z.string().min(1),
    top: z.number().int().min(1).max(50).optional(),
    nextLink: z.url().optional(),
  });

  reg(
    "teams_chat_messages",
    "List messages in a chat.",
    teamsChatMessagesSchema,
    async (parsed) => {
      const token = requireProcessEnv("MICROSOFT_OAUTH_ACCESS_TOKEN");
      const id = encodeURIComponent(parsed.chatId);
      const initial = `/chats/${id}/messages?$top=${String(parsed.top ?? 25)}`;
      const r = await teamsPagedGraph(token, parsed.nextLink, initial);
      return graphListResult(r);
    },
  );
}
