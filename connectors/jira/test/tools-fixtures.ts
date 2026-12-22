// Fixtures shared by the Jira tool tests.

import { withEnv } from "../../../scripts/connector-tool-harness.ts";

export const SITE = "https://acme.atlassian.net";
export const BASIC = `Basic ${Buffer.from("dev@acme.io:jira-token").toString("base64")}`;

/** Run `fn` against a configured site. The base URL has no scheme and a trailing slash. */
export function onSite(fn: () => Promise<void>): Promise<void> {
  return withEnv(
    {
      JIRA_BASE_URL: " acme.atlassian.net/ ",
      JIRA_EMAIL: "dev@acme.io",
      JIRA_API_TOKEN: "jira-token",
    },
    fn,
  );
}
