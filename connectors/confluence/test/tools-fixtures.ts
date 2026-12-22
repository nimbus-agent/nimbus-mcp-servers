// Fixtures shared by the Confluence tool tests.

import { withEnv } from "../../../scripts/connector-tool-harness.ts";

export const API = "https://acme.atlassian.net/wiki/rest/api";

/** A Cloud site given without a scheme or the /wiki suffix, as users often paste it. */
export function configured(fn: () => Promise<void>): Promise<void> {
  return withEnv(
    {
      CONFLUENCE_BASE_URL: "acme.atlassian.net/",
      CONFLUENCE_EMAIL: "ada@example.com",
      CONFLUENCE_API_TOKEN: "atl-token",
    },
    fn,
  );
}
