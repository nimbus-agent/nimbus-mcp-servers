/** Issue tools: search, read, create, edit and comment. */

import { z } from "zod";
import {
  mcpJsonResult as jsonResult,
  mcpJsonResultFromTextIfOk,
} from "../../../../shared/mcp-tool-kit.ts";
import { issueKeyInPathSchema, jiraIssueKeySchema } from "./args.ts";
import type { JiraRegistrars } from "./registrars.ts";
import {
  DEFAULT_ISSUE_LIST_JQL,
  JQL_SEARCH_PATH,
  jiraFetch,
  plainToAdf,
  requireJiraConfig,
} from "./rest.ts";

export function registerIssueTools(kit: JiraRegistrars): void {
  const { reg, registerWriteTool } = kit;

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
      const res = await jiraFetch(baseUrl, email, token, JQL_SEARCH_PATH, {
        method: "POST",
        body,
      });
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

  const jiraIssueCreateSchema = z.object({
    projectKey: z.string().min(1),
    summary: z.string().min(1),
    description: z.string().optional(),
    issueTypeName: z.string().min(1).optional(),
  });

  registerWriteTool(
    "jira_issue_create",
    {
      mutates: "jira.issue.create",
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "project", value: p.projectKey }),
    },
    "Create a Jira issue (POST /rest/api/3/issue). Requires project key and summary.",
    jiraIssueCreateSchema,
    async (parsed) => {
      const { baseUrl, email, token } = requireJiraConfig();
      const fields: Record<string, unknown> = {
        project: { key: parsed.projectKey },
        summary: parsed.summary,
        issuetype: { name: parsed.issueTypeName ?? "Task" },
      };
      if (parsed.description !== undefined && parsed.description !== "") {
        fields["description"] = plainToAdf(parsed.description);
      }
      const body = JSON.stringify({ fields });
      const res = await jiraFetch(baseUrl, email, token, "/rest/api/3/issue", {
        method: "POST",
        body,
      });
      return mcpJsonResultFromTextIfOk("Jira", res, {
        jsonParseErrorMessage: "Jira: invalid JSON from issue create",
      });
    },
  );

  const jiraIssueUpdateSchema = z.object({
    issueKey: issueKeyInPathSchema,
    summary: z.string().min(1).optional(),
    description: z.string().optional(),
  });

  registerWriteTool(
    "jira_issue_update",
    {
      mutates: "jira.issue.update",
      // The update overwrites summary and/or description and keeps no copy, so both are read first
      // (the description as Jira's ADF document, untouched): the audit record is what restores them.
      recoverable: false,
      capturePreState: async (parsed) => {
        const { baseUrl, email, token } = requireJiraConfig();
        const key = encodeURIComponent(parsed.issueKey);
        const res = await jiraFetch(
          baseUrl,
          email,
          token,
          `/rest/api/3/issue/${key}?fields=summary,description`,
        );
        if (!res.ok) {
          throw new Error(`Jira ${String(res.status)}: ${res.text.slice(0, 200)}`);
        }
        const json = JSON.parse(res.text) as {
          fields?: { summary?: string; description?: unknown };
        };
        return {
          key: parsed.issueKey,
          summary: json.fields?.summary,
          description: json.fields?.description ?? null,
        };
      },
      scopeTargetOf: (p) => ({ kind: "issue", value: p.issueKey }),
    },
    "Update summary and/or description on a Jira issue (PUT /rest/api/3/issue/{key}).",
    jiraIssueUpdateSchema,
    async (parsed) => {
      if (parsed.summary === undefined && parsed.description === undefined) {
        throw new Error("Provide summary and/or description to update");
      }
      const { baseUrl, email, token } = requireJiraConfig();
      const fields: Record<string, unknown> = {};
      if (parsed.summary !== undefined) {
        fields["summary"] = parsed.summary;
      }
      if (parsed.description !== undefined) {
        fields["description"] = plainToAdf(parsed.description);
      }
      const key = encodeURIComponent(parsed.issueKey);
      const body = JSON.stringify({ fields });
      const res = await jiraFetch(baseUrl, email, token, `/rest/api/3/issue/${key}`, {
        method: "PUT",
        body,
      });
      if (!res.ok) {
        throw new Error(`Jira ${String(res.status)}: ${res.text.slice(0, 400)}`);
      }
      return jsonResult({ ok: true, issueKey: parsed.issueKey });
    },
  );

  const jiraCommentAddSchema = z.object({
    issueKey: issueKeyInPathSchema,
    body: z.string().min(1),
  });

  registerWriteTool(
    "jira_comment_add",
    {
      mutates: "jira.comment.add",
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "issue", value: p.issueKey }),
    },
    "Add a comment to a Jira issue (POST /rest/api/3/issue/{key}/comment).",
    jiraCommentAddSchema,
    async (parsed) => {
      const { baseUrl, email, token } = requireJiraConfig();
      const key = encodeURIComponent(parsed.issueKey);
      const payload = JSON.stringify({ body: plainToAdf(parsed.body) });
      const res = await jiraFetch(baseUrl, email, token, `/rest/api/3/issue/${key}/comment`, {
        method: "POST",
        body: payload,
      });
      return mcpJsonResultFromTextIfOk("Jira", res, {
        jsonParseErrorMessage: "Jira: invalid JSON from comment add",
      });
    },
  );
}
