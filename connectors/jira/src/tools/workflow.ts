/** Moving an issue along: its transitions and its assignee. */

import { z } from "zod";
import {
  mcpJsonResult as jsonResult,
  mcpJsonResultFromTextIfOk,
} from "../../../../shared/mcp-tool-kit.ts";
import { accountIdSchema, issueKeyInPathSchema, jiraIssueKeySchema } from "./args.ts";
import type { JiraRegistrars } from "./registrars.ts";
import { jiraFetch, requireJiraConfig } from "./rest.ts";

export function registerWorkflowTools(kit: JiraRegistrars): void {
  const { reg, registerWriteTool } = kit;

  reg(
    "jira_issue_transitions_list",
    "List the workflow transitions available to a Jira issue right now, with their ids and required fields (GET /rest/api/3/issue/{key}/transitions); read this before jira_issue_transition.",
    jiraIssueKeySchema,
    async (parsed) => {
      const { baseUrl, email, token } = requireJiraConfig();
      const key = encodeURIComponent(parsed.issueKey);
      const res = await jiraFetch(
        baseUrl,
        email,
        token,
        `/rest/api/3/issue/${key}/transitions?expand=transitions.fields`,
      );
      return mcpJsonResultFromTextIfOk("Jira", res, {
        jsonParseErrorMessage: "Jira: invalid JSON from transitions list",
      });
    },
  );

  const jiraIssueTransitionSchema = jiraIssueKeySchema.extend({
    transitionId: z
      .string()
      .regex(/^\d{1,20}$/, "transitionId is the numeric id from jira_issue_transitions_list"),
  });

  registerWriteTool(
    "jira_issue_transition",
    {
      mutates: "jira.issue.transition",
      // Workflows are often one-way (Done cannot always be left), so the status the issue is in
      // BEFORE the move is captured: it is the one thing the audit record needs to reverse it.
      recoverable: false,
      capturePreState: async (parsed) => {
        const { baseUrl, email, token } = requireJiraConfig();
        const key = encodeURIComponent(parsed.issueKey);
        const res = await jiraFetch(
          baseUrl,
          email,
          token,
          `/rest/api/3/issue/${key}?fields=status`,
        );
        if (!res.ok) {
          throw new Error(`Jira ${String(res.status)}: ${res.text.slice(0, 200)}`);
        }
        const json = JSON.parse(res.text) as {
          fields?: { status?: { name?: string; id?: string } };
        };
        return { status: json.fields?.status?.name ?? json.fields?.status?.id };
      },
      scopeTargetOf: (p) => ({ kind: "issue", value: p.issueKey }),
    },
    "Move a Jira issue through its workflow with a transition id from jira_issue_transitions_list (POST /rest/api/3/issue/{key}/transitions); workflows can be one-way, so this may not be reversible.",
    jiraIssueTransitionSchema,
    async (parsed) => {
      const { baseUrl, email, token } = requireJiraConfig();
      const key = encodeURIComponent(parsed.issueKey);
      const res = await jiraFetch(baseUrl, email, token, `/rest/api/3/issue/${key}/transitions`, {
        method: "POST",
        body: JSON.stringify({ transition: { id: parsed.transitionId } }),
      });
      if (!res.ok) {
        throw new Error(`Jira ${String(res.status)}: ${res.text.slice(0, 400)}`);
      }
      return jsonResult({
        ok: true,
        issueKey: parsed.issueKey,
        transitionId: parsed.transitionId,
      });
    },
  );

  registerWriteTool(
    "jira_issue_assign",
    {
      mutates: "jira.issue.assign",
      // An assignment replaces the previous assignee; putting it back needs that account id, so it
      // is captured first.
      recoverable: false,
      capturePreState: async (parsed) => {
        const { baseUrl, email, token } = requireJiraConfig();
        const key = encodeURIComponent(parsed.issueKey);
        const res = await jiraFetch(
          baseUrl,
          email,
          token,
          `/rest/api/3/issue/${key}?fields=assignee`,
        );
        if (!res.ok) {
          throw new Error(`Jira ${String(res.status)}: ${res.text.slice(0, 200)}`);
        }
        const json = JSON.parse(res.text) as {
          fields?: { assignee?: { accountId?: string } | null };
        };
        return { assigneeAccountId: json.fields?.assignee?.accountId ?? null };
      },
      scopeTargetOf: (p) => ({ kind: "issue", value: p.issueKey }),
    },
    "Assign a Jira issue to an account, or unassign it (PUT /rest/api/3/issue/{key}/assignee). accountId is required: a Jira account id assigns the issue to that account, and null unassigns it. A name, an email or -1 (the project default) is refused. It changes only the assignee; the previous one is recorded first.",
    z.object({ issueKey: issueKeyInPathSchema, accountId: accountIdSchema.nullable() }),
    async (parsed) => {
      const { baseUrl, email, token } = requireJiraConfig();
      const key = encodeURIComponent(parsed.issueKey);
      const res = await jiraFetch(baseUrl, email, token, `/rest/api/3/issue/${key}/assignee`, {
        method: "PUT",
        body: JSON.stringify({ accountId: parsed.accountId }),
      });
      if (!res.ok) {
        throw new Error(`Jira ${String(res.status)}: ${res.text.slice(0, 400)}`);
      }
      return jsonResult({ ok: true, issueKey: parsed.issueKey, accountId: parsed.accountId });
    },
  );
}
