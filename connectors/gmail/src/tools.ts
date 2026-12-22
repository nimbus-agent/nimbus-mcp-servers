import type { ConsentServer } from "../../../shared/consent-kit.ts";
import { registerReadTools } from "./tools/reading.ts";
import { createGmailRegistrars } from "./tools/registrars.ts";
import { registerWriteTools } from "./tools/writing.ts";

export function registerGmailTools(
  server: ConsentServer & { tool: (...args: never) => unknown },
): void {
  const kit = createGmailRegistrars(server);
  registerReadTools(kit);
  registerWriteTools(kit);
}
