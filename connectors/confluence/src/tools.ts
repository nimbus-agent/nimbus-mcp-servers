import type { ConsentServer } from "../../../shared/consent-kit.ts";
import { registerReadTools } from "./tools/reading.ts";
import { createConfluenceRegistrars } from "./tools/registrars.ts";
import { registerCommentAndAppendTools, registerPageWriteTools } from "./tools/writing.ts";

export type { PageAncestor } from "./tools/reading.ts";

export { withAncestorSummaries } from "./tools/reading.ts";

/** Tool names exposed by this connector — for contract/introspection tests. */
export const CONFLUENCE_TOOL_NAMES = [
  "confluence_space_list",
  "confluence_page_list",
  "confluence_page_get",
  "confluence_blogpost_list",
  "confluence_blogpost_get",
  "confluence_comment_list",
  "confluence_page_create",
  "confluence_kb_append",
  "confluence_page_update",
  "confluence_comment_add",
  "confluence_page_append",
] as const;

export function registerConfluenceTools(
  server: ConsentServer & { tool: (...args: never) => unknown },
): void {
  const kit = createConfluenceRegistrars(server);
  registerReadTools(kit);
  registerPageWriteTools(kit);
  registerCommentAndAppendTools(kit);
}
