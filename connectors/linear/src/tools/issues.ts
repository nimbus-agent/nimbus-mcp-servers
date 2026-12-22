/** Issue read tools: list and get. */

import { z } from "zod";
import { mcpJsonResult as jsonResult, requireProcessEnv } from "../../../../shared/mcp-tool-kit.ts";
import { linearGqlData, linearGraphql } from "./graphql.ts";
import type { LinearRegistrars } from "./registrars.ts";

export function registerIssueTools(kit: LinearRegistrars): void {
  const { reg } = kit;

  const linearIssueListSchema = z.object({
    first: z.number().int().min(1).max(100).optional(),
    teamId: z.string().min(1).optional(),
    stateName: z.string().min(1).optional(),
    assigneeId: z.string().min(1).optional(),
  });

  reg(
    "linear_issue_list",
    "List Linear issues with optional filters (team id, state name, assignee id).",
    linearIssueListSchema,
    async (parsed) => {
      const apiKey = requireProcessEnv("LINEAR_API_KEY");
      const filter: Record<string, unknown> = {};
      if (parsed.teamId !== undefined) {
        filter["team"] = { id: { eq: parsed.teamId } };
      }
      if (parsed.stateName !== undefined) {
        filter["state"] = { name: { eq: parsed.stateName } };
      }
      if (parsed.assigneeId !== undefined) {
        filter["assignee"] = { id: { eq: parsed.assigneeId } };
      }
      const hasFilter = Object.keys(filter).length > 0;
      const q = hasFilter
        ? `
        query IssueList($first: Int!, $filter: IssueFilter!) {
          issues(first: $first, filter: $filter, orderBy: updatedAt) {
            nodes {
              id
              identifier
              title
              updatedAt
              url
              state { id name type }
              team { id name key }
            }
          }
        }
      `
        : `
        query IssueList($first: Int!) {
          issues(first: $first, orderBy: updatedAt) {
            nodes {
              id
              identifier
              title
              updatedAt
              url
              state { id name type }
              team { id name key }
            }
          }
        }
      `;
      type Out = {
        issues: {
          nodes: ReadonlyArray<Record<string, unknown>>;
        };
      };
      const vars: Record<string, unknown> = { first: parsed.first ?? 50 };
      if (hasFilter) {
        vars["filter"] = filter;
      }
      const res = await linearGraphql<Out>(apiKey, q, vars);
      return jsonResult(linearGqlData(res));
    },
  );

  const linearIssueIdSchema = z.object({ issueId: z.string().min(1) });

  reg(
    "linear_issue_get",
    "Get a single Linear issue by UUID id.",
    linearIssueIdSchema,
    async (parsed) => {
      const apiKey = requireProcessEnv("LINEAR_API_KEY");
      const q = `
        query IssueGet($id: String!) {
          issue(id: $id) {
            id
            identifier
            title
            description
            updatedAt
            createdAt
            url
            priority
            state { id name type }
            team { id name key }
            assignee { id name displayName }
          }
        }
      `;
      type Out = { issue: Record<string, unknown> | null };
      const res = await linearGraphql<Out>(apiKey, q, { id: parsed.issueId });
      return jsonResult(linearGqlData(res));
    },
  );
}
