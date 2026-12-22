/** Workspace user lookup tools. */

import { z } from "zod";
import { putOptionalNonEmptyString, requireProcessEnv } from "../../../../shared/mcp-tool-kit.ts";
import type { SlackRegistrars } from "./registrars.ts";
import { slackInvokeJson, slackInvokeJsonWithToken } from "./web-api.ts";

export function registerUserTools(kit: SlackRegistrars): void {
  const { reg } = kit;

  const slackUserListSchema = z.object({
    limit: z.number().int().min(1).max(200).optional(),
    cursor: z.string().optional(),
  });

  reg(
    "slack_user_list",
    "List users in the workspace (paginated).",
    slackUserListSchema,
    async (parsed) => {
      const body: Record<string, unknown> = { limit: parsed.limit ?? 100 };
      putOptionalNonEmptyString(body, "cursor", parsed.cursor);
      return slackInvokeJson("users.list", body, "Slack users.list");
    },
  );

  const slackUserGetSchema = z.object({ user: z.string().min(1) });

  reg("slack_user_get", "Get a single user profile by ID.", slackUserGetSchema, async (parsed) =>
    slackInvokeJson("users.info", { user: parsed.user }, "Slack users.info"),
  );
}

export function registerUserInfoTools(kit: SlackRegistrars): void {
  const { reg } = kit;

  // --- ChatOps operational tools (Slice 5) -------------------------------------------------------
  // These use the bot/app tokens (xoxb-/xapp-), distinct from the user token the read tools use.
  // Only `chatops/reply-dispatcher.ts` + `chatops/transport/` reference `slack_chat_post` (static D17).

  const slackUserInfoSchema = z.object({ user: z.string().min(1) });

  reg(
    "slack_user_info",
    "Fetch a Slack user's profile (incl. email) by user id (ChatOps identity mapping; bot token).",
    slackUserInfoSchema,
    async (parsed) =>
      slackInvokeJsonWithToken(
        requireProcessEnv("SLACK_BOT_TOKEN"),
        "users.info",
        { user: parsed.user },
        "Slack users.info",
      ),
  );
}
