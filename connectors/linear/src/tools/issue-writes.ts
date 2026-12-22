/** Creating and updating issues, and commenting on them. */

import { z } from "zod";
import { mcpJsonResult as jsonResult, requireProcessEnv } from "../../../../shared/mcp-tool-kit.ts";
import { linearGqlData, linearGraphql } from "./graphql.ts";
import type { LinearRegistrars } from "./registrars.ts";

export function registerIssueWriteTools(kit: LinearRegistrars): void {
  const { registerWriteTool } = kit;

  const linearIssueCreateSchema = z.object({
    teamId: z.string().min(1),
    title: z.string().min(1),
    description: z.string().optional(),
    priority: z.number().int().min(0).max(4).optional(),
    stateId: z.string().min(1).optional(),
    assigneeId: z.string().min(1).optional(),
  });

  registerWriteTool(
    "linear_issue_create",
    {
      mutates: "linear.issue.create",
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "team", value: p.teamId }),
    },
    "Create a Linear issue (requires teamId and title).",
    linearIssueCreateSchema,
    async (parsed) => {
      const apiKey = requireProcessEnv("LINEAR_API_KEY");
      const input: Record<string, unknown> = {
        teamId: parsed.teamId,
        title: parsed.title,
      };
      if (parsed.description !== undefined) {
        input["description"] = parsed.description;
      }
      if (parsed.priority !== undefined) {
        input["priority"] = parsed.priority;
      }
      if (parsed.stateId !== undefined) {
        input["stateId"] = parsed.stateId;
      }
      if (parsed.assigneeId !== undefined) {
        input["assigneeId"] = parsed.assigneeId;
      }
      const q = `
        mutation IssueCreate($input: IssueCreateInput!) {
          issueCreate(input: $input) {
            success
            issue { id identifier url title }
          }
        }
      `;
      type Out = { issueCreate: { success: boolean; issue: Record<string, unknown> | null } };
      const res = await linearGraphql<Out>(apiKey, q, { input });
      return jsonResult(linearGqlData(res));
    },
  );

  const linearIssueUpdateSchema = z.object({
    issueId: z.string().min(1),
    title: z.string().min(1).optional(),
    description: z.string().optional(),
    stateId: z.string().min(1).optional(),
    priority: z.number().int().min(0).max(4).optional(),
    assigneeId: z.string().min(1).optional(),
  });

  registerWriteTool(
    "linear_issue_update",
    {
      mutates: "linear.issue.update",
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "issue", value: p.issueId }),
    },
    "Update a Linear issue by id.",
    linearIssueUpdateSchema,
    async (parsed) => {
      const apiKey = requireProcessEnv("LINEAR_API_KEY");
      const input: Record<string, unknown> = {};
      if (parsed.title !== undefined) {
        input["title"] = parsed.title;
      }
      if (parsed.description !== undefined) {
        input["description"] = parsed.description;
      }
      if (parsed.stateId !== undefined) {
        input["stateId"] = parsed.stateId;
      }
      if (parsed.priority !== undefined) {
        input["priority"] = parsed.priority;
      }
      if (parsed.assigneeId !== undefined) {
        input["assigneeId"] = parsed.assigneeId;
      }
      const q = `
        mutation IssueUpdate($id: String!, $input: IssueUpdateInput!) {
          issueUpdate(id: $id, input: $input) {
            success
            issue { id identifier url title updatedAt }
          }
        }
      `;
      type Out = {
        issueUpdate: { success: boolean; issue: Record<string, unknown> | null };
      };
      const res = await linearGraphql<Out>(apiKey, q, {
        id: parsed.issueId,
        input,
      });
      return jsonResult(linearGqlData(res));
    },
  );

  const linearCommentCreateSchema = z.object({
    issueId: z.string().min(1),
    body: z.string().min(1),
  });

  registerWriteTool(
    "linear_comment_create",
    {
      mutates: "linear.comment.create",
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "issue", value: p.issueId }),
    },
    "Add a comment to a Linear issue.",
    linearCommentCreateSchema,
    async (parsed) => {
      const apiKey = requireProcessEnv("LINEAR_API_KEY");
      const q = `
        mutation CommentCreate($input: CommentCreateInput!) {
          commentCreate(input: $input) {
            success
            comment { id body createdAt }
          }
        }
      `;
      type Out = {
        commentCreate: { success: boolean; comment: Record<string, unknown> | null };
      };
      const res = await linearGraphql<Out>(apiKey, q, {
        input: { issueId: parsed.issueId, body: parsed.body },
      });
      return jsonResult(linearGqlData(res));
    },
  );
}
