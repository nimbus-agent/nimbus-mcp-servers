/** What the Superset tests share. */

import { withEnv } from "../../../scripts/connector-tool-harness.ts";

export const BASE = "https://superset.example.com";

/** Runs `fn` with Superset's address and login set. The address ends in a slash, as users type it. */
export function configured(fn: () => Promise<void>): Promise<void> {
  return withEnv(
    { SUPERSET_URL: `${BASE}/`, SUPERSET_USERNAME: "admin", SUPERSET_PASSWORD: "pw" },
    fn,
  );
}
