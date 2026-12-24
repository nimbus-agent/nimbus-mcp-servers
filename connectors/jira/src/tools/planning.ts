/** Board, sprint and epic listing tools. */

import { z } from "zod";
import { mcpJsonResultFromTextIfOk } from "../../../../shared/mcp-tool-kit.ts";
import type { JiraRegistrars } from "./registrars.ts";
import { JQL_SEARCH_PATH, jiraFetch, requireJiraConfig } from "./rest.ts";

export function registerPlanningTools(kit: JiraRegistrars): void {
  const { reg } = kit;

  const jiraBoardListSchema = z.object({
    startAt: z.number().int().min(0).optional(),
    maxResults: z.number().int().min(1).max(50).optional(),
  });

  reg(
    "jira_board_list",
    "List Jira boards (GET /rest/agile/1.0/board).",
    jiraBoardListSchema,
    async (parsed) => {
      const { baseUrl, email, token } = requireJiraConfig();
      const start = parsed.startAt ?? 0;
      const max = parsed.maxResults ?? 50;
      const res = await jiraFetch(
        baseUrl,
        email,
        token,
        `/rest/agile/1.0/board?startAt=${String(start)}&maxResults=${String(max)}`,
      );
      return mcpJsonResultFromTextIfOk("Jira", res, {
        jsonParseErrorMessage: "Jira: invalid JSON from board list",
      });
    },
  );

  const jiraSprintListSchema = z.object({
    boardId: z.number().int().min(1),
    startAt: z.number().int().min(0).optional(),
    maxResults: z.number().int().min(1).max(50).optional(),
  });

  reg(
    "jira_sprint_list",
    "List sprints for a board (GET /rest/agile/1.0/board/{boardId}/sprint).",
    jiraSprintListSchema,
    async (parsed) => {
      const { baseUrl, email, token } = requireJiraConfig();
      const start = parsed.startAt ?? 0;
      const max = parsed.maxResults ?? 50;
      const bid = String(parsed.boardId);
      const res = await jiraFetch(
        baseUrl,
        email,
        token,
        `/rest/agile/1.0/board/${bid}/sprint?startAt=${String(start)}&maxResults=${String(max)}`,
      );
      return mcpJsonResultFromTextIfOk("Jira", res, {
        jsonParseErrorMessage: "Jira: invalid JSON from sprint list",
      });
    },
  );

  const jiraEpicListSchema = z.object({
    // Spliced into `project = <key> AND issuetype = Epic`, so it must be a key (a letter, then
    // letters, digits or '_') or a numeric project id, never JQL that widens the search. A
    // refine, so the listed schema is unchanged.
    projectKey: z
      .string()
      .min(1)
      .refine((key) => /^(?:[A-Za-z]\w{0,254}|\d{1,18})$/.test(key), {
        message:
          "a Jira project key is a letter then letters, digits or '_', or a numeric project id",
      }),
    maxResults: z.number().int().min(1).max(100).optional(),
  });

  reg(
    "jira_epic_list",
    "List epics in a project via JQL search.",
    jiraEpicListSchema,
    async (parsed) => {
      const { baseUrl, email, token } = requireJiraConfig();
      const pk = parsed.projectKey;
      const jql = `project = ${pk} AND issuetype = Epic ORDER BY updated DESC`;
      const body = JSON.stringify({
        jql,
        maxResults: parsed.maxResults ?? 50,
        fields: ["summary", "updated", "status"],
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
        jsonParseErrorMessage: "Jira: invalid JSON from epic search",
      });
    },
  );
}
