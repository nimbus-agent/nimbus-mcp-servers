/** Argument shapes several Jira tool modules share. */

import { z } from "zod";

/**
 * An issue key (`ENG-7`) or numeric issue id: it reaches a URL path, so anything else (a `..`, a
 * slash, a space) is refused rather than encoded.
 */
export const issueKeyInPathSchema = z
  .string()
  .max(255)
  .regex(
    /^(?:[A-Za-z][A-Za-z0-9_]*-[1-9]\d*|[1-9]\d*)$/, // NOSONAR S6353: this pattern is serialized into the tool's inputSchema, which the gateway hashes into each approval; `\w` would change the bytes and suspend each approved tool whose inputSchema uses it
    "issueKey is an issue key like ENG-7 or a numeric issue id",
  );

/**
 * A Jira Cloud account id (`5b10a2844c20165700ede21g`, `557058:f58131cb-...`). A name or email is
 * not one, and `-1` (Jira's "default assignee") is refused so the tool does only what it says.
 */
export const accountIdSchema = z
  .string()
  .max(128)
  .regex(
    /^[A-Za-z0-9][A-Za-z0-9:_-]*$/,
    "accountId is a Jira account id, or null to unassign; a name, an email or -1 is refused",
  );

export const jiraIssueKeySchema = z.object({ issueKey: issueKeyInPathSchema });
