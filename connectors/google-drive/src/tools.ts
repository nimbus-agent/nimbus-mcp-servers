import type { ConsentServer } from "../../../shared/consent-kit.ts";
import { registerReadTools } from "./tools/reading.ts";
import { createGoogleDriveRegistrars } from "./tools/registrars.ts";
import { registerWriteTools } from "./tools/writing.ts";

/** Tool names exposed by this connector — for contract/introspection tests. */
export const GOOGLE_DRIVE_TOOL_NAMES = [
  "gdrive_file_list",
  "gdrive_file_metadata",
  "gdrive_file_search",
  "gdrive_file_download",
  "gdrive_file_create",
  "gdrive_file_trash",
  "gdrive_file_move",
  "gdrive_file_rename",
] as const;

export function registerGoogleDriveTools(
  server: ConsentServer & { tool: (...args: never) => unknown },
): void {
  const kit = createGoogleDriveRegistrars(server);
  registerReadTools(kit);
  registerWriteTools(kit);
}
