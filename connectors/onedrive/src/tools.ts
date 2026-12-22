import type { ConsentServer } from "../../../shared/consent-kit.ts";
import { registerReadTools } from "./tools/reading.ts";
import { createOnedriveRegistrars } from "./tools/registrars.ts";
import { registerWriteTools } from "./tools/writing.ts";

/** Tool names exposed by this connector — for contract/introspection tests. */
export const ONEDRIVE_TOOL_NAMES = [
  "onedrive_item_list",
  "onedrive_item_get",
  "onedrive_item_download",
  "onedrive_item_search",
  "onedrive_item_delete",
  "onedrive_item_move",
] as const;

export function registerOnedriveTools(
  server: ConsentServer & { tool: (...args: never) => unknown },
): void {
  const kit = createOnedriveRegistrars(server);
  registerReadTools(kit);
  registerWriteTools(kit);
}
