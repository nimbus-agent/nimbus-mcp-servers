/** Issue read tools: search and get. */

import { z } from "zod";
import { mcpJsonResultFromTextIfOk } from "../../../../shared/mcp-tool-kit.ts";
import { jiraIssueKeySchema } from "./args.ts";
import type { JiraRegistrars } from "./registrars.ts";
import { DEFAULT_ISSUE_LIST_JQL, JQL_SEARCH_PATH, jiraFetch, requireJiraConfig } from "./rest.ts";

export function registerIssueTools(kit: JiraRegistrars): void {
  const { reg } = kit;

  const jiraIssueListSchema = z.object({
    jql: z.string().min(1).optional(),
    nextPageToken: z.string().min(1).max(4096).optional(),
    maxResults: z.number().int().min(1).max(100).optional(),
  });

  reg(
    "jira_issue_list",
    "Search Jira issues with JQL (Jira Cloud REST POST /rest/api/3/search/jql). The JQL must be bounded (a search restriction, not only an ORDER BY); with none, issues updated in the last 30 days. For the next page, pass the reply's `nextPageToken`; there is none on the last page.",
    jiraIssueListSchema,
    async (parsed) => {
      const { baseUrl, email, token } = requireJiraConfig();
      const jql = parsed.jql ?? DEFAULT_ISSUE_LIST_JQL;
      const body = JSON.stringify({
        jql,
        ...(parsed.nextPageToken === undefined ? {} : { nextPageToken: parsed.nextPageToken }),
        maxResults: parsed.maxResults ?? 50,
        fields: [
          "summary",
          "description",
          "updated",
          "status",
          "issuetype",
          "priority",
          "assignee",
        ],
      });
      const res = await jiraFetch(
        baseUrl,
        email,
        token,
        JQL_SEARCH_PATH,
        { method: "POST", body },
        { read: true },
      );
      return mcpJsonResultFromTextIfOk("Jira", res, {
        jsonParseErrorMessage: "Jira: invalid JSON from search",
      });
    },
  );

  reg(
    "jira_issue_get",
    "Get a Jira issue by key or id (GET /rest/api/3/issue/{issueIdOrKey}).",
    jiraIssueKeySchema,
    async (parsed) => {
      const { baseUrl, email, token } = requireJiraConfig();
      const key = encodeURIComponent(parsed.issueKey);
      const res = await jiraFetch(
        baseUrl,
        email,
        token,
        `/rest/api/3/issue/${key}?fields=summary,description,updated,status,issuetype,priority,assignee,comment`,
      );
      return mcpJsonResultFromTextIfOk("Jira", res, {
        jsonParseErrorMessage: "Jira: invalid JSON from issue get",
      });
    },
  );
}
