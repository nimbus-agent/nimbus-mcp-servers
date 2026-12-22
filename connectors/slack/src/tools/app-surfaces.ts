/** App surfaces: opening a modal view and a Socket Mode connection. */

import { z } from "zod";
import { requireProcessEnv } from "../../../../shared/mcp-tool-kit.ts";
import type { SlackRegistrars } from "./registrars.ts";
import { SLACK_PAYLOAD_MAX_BYTES, serialisedBytes, slackInvokeJsonWithToken } from "./web-api.ts";

export function registerAppSurfaceTools(kit: SlackRegistrars): void {
  const { reg, registerWriteTool } = kit;

  const slackViewsOpenSchema = z.object({
    trigger_id: z.string().min(1),
    view: z
      .looseObject({ type: z.literal("modal") })
      .refine((v) => serialisedBytes(v) <= SLACK_PAYLOAD_MAX_BYTES, {
        message: `view must serialise to at most ${SLACK_PAYLOAD_MAX_BYTES} bytes`,
      }),
  });

  registerWriteTool(
    "slack_views_open",
    {
      mutates: "slack.views.open",
      recoverable: true,
      scopeTargetOf: () => ({ kind: "view", value: "modal" }),
    },
    "Open a confirmation modal for a user who clicked a ChatOps card button (ChatOps operational surface; bot token).",
    slackViewsOpenSchema,
    async (parsed) =>
      slackInvokeJsonWithToken(
        requireProcessEnv("SLACK_BOT_TOKEN"),
        "views.open",
        { trigger_id: parsed.trigger_id, view: parsed.view },
        "Slack views.open",
      ),
  );

  const slackSocketOpenSchema = z.object({});

  reg(
    "slack_socket_open",
    "Open a Slack Socket Mode connection and return the short-lived wss:// URL (app-level token).",
    slackSocketOpenSchema,
    async () =>
      slackInvokeJsonWithToken(
        requireProcessEnv("SLACK_APP_TOKEN"), // xapp-… (Socket Mode app-level token)
        "apps.connections.open",
        {},
        "Slack apps.connections.open",
      ),
  );
}
