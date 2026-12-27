/** The registrar types the CloudZero tool modules take. */

import type { createWriteToolRegistrar } from "../../../../shared/consent-kit.ts";
import type { createZodToolRegistrar } from "../../../../shared/mcp-tool-kit.ts";

/** The read registrar `createZodToolRegistrar` returns. */
export type ReadRegistrar = ReturnType<typeof createZodToolRegistrar>;

export type WriteRegistrar = ReturnType<typeof createWriteToolRegistrar>;
