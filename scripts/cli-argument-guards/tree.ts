/** Where the connectors are. */

import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = join(fileURLToPath(import.meta.url), "..", "..", "..");
export const CONNECTORS = join(ROOT, "connectors");
