import type { ConsentServer } from "../../../shared/consent-kit.ts";
import { registerDailyNoteTools } from "./tools/daily-note.ts";
import { registerNoteTools } from "./tools/reading.ts";
import { createObsidianRegistrars } from "./tools/registrars.ts";

export type { PositionedRead } from "./tools/daily-note-files.ts";
export {
  DAILY_NOTE_TAIL_BYTES,
  formatDailyNoteFilename,
  readUtf8Tail,
  resolveDailyNoteRelativePath,
} from "./tools/daily-note-files.ts";
export { assertRealpathWithinVault } from "./tools/vault-paths.ts";

/** Tool names exposed by this connector — for contract/introspection tests. */
export const OBSIDIAN_TOOL_NAMES = [
  "obsidian_list",
  "obsidian_get",
  "obsidian_search",
  "obsidian_append_to_daily_note",
  "obsidian_daily_note_get",
] as const;

export function registerObsidianTools(
  server: ConsentServer & { tool: (...args: never) => unknown },
): void {
  const kit = createObsidianRegistrars(server);
  registerNoteTools(kit);
  registerDailyNoteTools(kit);
}
