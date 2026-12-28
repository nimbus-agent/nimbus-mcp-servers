/** What the Wiz tests share. */

import { withEnv } from "../../../scripts/connector-tool-harness.ts";

/** Runs `fn` with Wiz's credentials set, and its addresses left at their defaults. */
export function configured(fn: () => Promise<void>): Promise<void> {
  return withEnv(
    {
      WIZ_CLIENT_ID: "client-id",
      WIZ_CLIENT_SECRET: "client-secret",
      WIZ_API_URL: undefined,
      WIZ_AUTH_URL: undefined,
    },
    fn,
  );
}
