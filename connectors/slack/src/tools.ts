import type { ConsentServer } from "../../../shared/consent-kit.ts";
import { registerAppSurfaceTools } from "./tools/app-surfaces.ts";
import { registerConversationTools, registerSearchTools } from "./tools/conversations.ts";
import { registerChatPostTools, registerMessageTools } from "./tools/messages.ts";
import { createSlackRegistrars } from "./tools/registrars.ts";
import { registerUserInfoTools, registerUserTools } from "./tools/users.ts";

export { SLACK_PAYLOAD_MAX_BYTES } from "./tools/web-api.ts";

/** Tool names exposed by this connector — for contract/introspection tests. */
export const SLACK_TOOL_NAMES = [
  "slack_channel_list",
  "slack_channel_history",
  "slack_thread_replies",
  "slack_dm_list",
  "slack_dm_history",
  "slack_user_list",
  "slack_user_get",
  "slack_search",
  "slack_message_post",
  "slack_message_post_dm",
  "slack_user_info",
  "slack_chat_post",
  "slack_views_open",
  "slack_socket_open",
] as const;

export function registerSlackTools(
  server: ConsentServer & { tool: (...args: never) => unknown },
): void {
  const kit = createSlackRegistrars(server);
  registerConversationTools(kit);
  registerUserTools(kit);
  registerSearchTools(kit);
  registerMessageTools(kit);
  registerUserInfoTools(kit);
  registerChatPostTools(kit);
  registerAppSurfaceTools(kit);
}
