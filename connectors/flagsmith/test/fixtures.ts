/** What the Flagsmith tests share. */

import { withEnv } from "../../../scripts/connector-tool-harness.ts";

/** Runs `fn` with a Flagsmith token set, against the default address. */
export function configured(fn: () => Promise<void>): Promise<void> {
  return withEnv({ FLAGSMITH_TOKEN: "fs-token", FLAGSMITH_API_BASE: undefined }, fn);
}
