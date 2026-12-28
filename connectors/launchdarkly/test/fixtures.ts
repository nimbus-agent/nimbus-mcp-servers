/** What the LaunchDarkly tests share. */

import { withEnv } from "../../../scripts/connector-tool-harness.ts";

/** Runs `fn` with a LaunchDarkly token set, against the default address. */
export function configured(fn: () => Promise<void>): Promise<void> {
  return withEnv({ LAUNCHDARKLY_TOKEN: "api-ld", LAUNCHDARKLY_BASE_URL: undefined }, fn);
}
