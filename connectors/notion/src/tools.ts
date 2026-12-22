import type { ConsentServer } from "../../../shared/consent-kit.ts";
import { registerReadTools } from "./tools/reading.ts";
import { createNotionRegistrars } from "./tools/registrars.ts";
import { registerBlockAndCommentTools, registerPageWriteTools } from "./tools/writing.ts";

/** Tool names exposed by this connector — for contract/introspection tests. */
export const NOTION_TOOL_NAMES = [
  "notion_page_list",
  "notion_page_get",
  "notion_database_list",
  "notion_database_query",
  "notion_block_children",
  "notion_comment_list",
  "notion_page_create",
  "notion_kb_append",
  "notion_page_update",
  "notion_block_append",
  "notion_comment_create",
] as const;

export function registerNotionTools(
  server: ConsentServer & { tool: (...args: never) => unknown },
): void {
  const kit = createNotionRegistrars(server);
  registerReadTools(kit);
  registerPageWriteTools(kit);
  registerBlockAndCommentTools(kit);
}
