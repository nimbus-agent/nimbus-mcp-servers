/** What the Ramp tests share. */

import { withEnv } from "../../../scripts/connector-tool-harness.ts";

/** Runs `fn` with Ramp's credentials set. */
export function configured(fn: () => Promise<void>): Promise<void> {
  return withEnv({ RAMP_CLIENT_ID: "client-id", RAMP_CLIENT_SECRET: "client-secret" }, fn);
}
