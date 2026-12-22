import type { ConsentServer } from "../../../shared/consent-kit.ts";
import { registerMessageTools, registerUserAndChatTools } from "./tools/messaging.ts";
import { registerReadTools } from "./tools/reading.ts";
import { createTeamsRegistrars } from "./tools/registrars.ts";

export { TEAMS_ATTACHMENTS_MAX_BYTES } from "./tools/graph.ts";

/** Tool names exposed by this connector — for contract/introspection tests. */
export const TEAMS_TOOL_NAMES = [
  "teams_team_list",
  "teams_channel_list",
  "teams_channel_messages",
  "teams_chat_list",
  "teams_chat_messages",
  "teams_message_post",
  "teams_message_post_chat",
  "teams_user_info",
  "teams_chat_post",
] as const;

export function registerTeamsTools(
  server: ConsentServer & { tool: (...args: never) => unknown },
): void {
  const kit = createTeamsRegistrars(server);
  registerReadTools(kit);
  registerMessageTools(kit);
  registerUserAndChatTools(kit);
}
