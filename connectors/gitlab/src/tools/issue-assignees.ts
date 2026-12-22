/** Changing an issue's assignees through GraphQL, which can add or remove names without replacing the list. */

import { z } from "zod";
import { guardedFetch } from "../../../../shared/guarded-fetch.ts";
import { mcpJsonResult as jsonResult, requireProcessEnv } from "../../../../shared/mcp-tool-kit.ts";
import { toRestFetchResult } from "../../../../shared/rest-tool-kit.ts";
import { gitlabIssueGetSchema, projectPathArg } from "./args.ts";
import type { GitlabRegistrars } from "./registrars.ts";
import { apiBase } from "./rest.ts";

/** `<origin>/api/graphql` for the configured REST base, with or without its `/api/v4` suffix. */
function graphqlUrl(): string {
  return `${apiBase().replace(/\/api\/v4$/, "")}/api/graphql`;
}

/** APPEND is the whole point: REPLACE would drop the assignees already on the issue. */
const SET_ASSIGNEES_APPEND =
  "mutation($projectPath: ID!, $iid: String!, $assigneeUsernames: [String!]!) {" +
  " issueSetAssignees(input: { projectPath: $projectPath, iid: $iid," +
  " assigneeUsernames: $assigneeUsernames, operationMode: APPEND }) { errors } }";

/** REMOVE drops only the usernames named, atomically on the server: no read-then-replace race. */
const SET_ASSIGNEES_REMOVE =
  "mutation($projectPath: ID!, $iid: String!, $assigneeUsernames: [String!]!) {" +
  " issueSetAssignees(input: { projectPath: $projectPath, iid: $iid," +
  " assigneeUsernames: $assigneeUsernames, operationMode: REMOVE }) { errors } }";

/** The first GraphQL failure in a response (transport-level or the mutation's own), if any. */
function graphqlFailure(json: unknown): string | undefined {
  const body = json as {
    errors?: readonly { message?: string }[];
    data?: { issueSetAssignees?: { errors?: readonly string[] } | null } | null;
  } | null;
  if (body?.errors !== undefined && body.errors.length > 0) {
    return body.errors.map((e) => e.message ?? "unknown error").join("; ");
  }
  const inner = body?.data?.issueSetAssignees;
  if (inner === undefined || inner === null) {
    return "no issueSetAssignees result";
  }
  return inner.errors !== undefined && inner.errors.length > 0
    ? inner.errors.join("; ")
    : undefined;
}

/**
 * One `issueSetAssignees` mutation; throws on a non-ok status or any GraphQL failure. GitLab
 * documents `Authorization: Bearer` for /api/graphql (PRIVATE-TOKEN is the REST header), so this
 * request bypasses glFetch. Never the private_token query parameter: a token in a URL is logged.
 */
async function setIssueAssignees(
  query: string,
  parsed: {
    readonly projectPath: string;
    readonly issueIid: number;
    readonly assigneeUsernames: readonly string[];
  },
): Promise<void> {
  const token = requireProcessEnv("GITLAB_PAT");
  const res = await toRestFetchResult(
    await guardedFetch(
      "GitLab",
      graphqlUrl(),
      {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          query,
          variables: {
            projectPath: parsed.projectPath,
            iid: String(parsed.issueIid),
            assigneeUsernames: parsed.assigneeUsernames,
          },
        }),
      },
      { requireSecureBase: false },
    ),
  );
  if (!res.ok) {
    throw new Error(`GitLab ${String(res.status)}: ${res.text.slice(0, 300)}`);
  }
  const failure = graphqlFailure(res.json);
  if (failure !== undefined) {
    throw new Error(`GitLab GraphQL: ${failure}`);
  }
}

export function registerIssueAssigneeTools(kit: GitlabRegistrars): void {
  const { registerWriteTool } = kit;

  // REST "Update an issue" can only REPLACE assignees (`assignee_ids`), so the add goes through
  // GraphQL's issueSetAssignees in APPEND mode: one atomic server-side add that removes nobody.
  registerWriteTool(
    "gitlab_issue_assignees_add",
    {
      mutates: "gitlab.issue.assignees.add",
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "repo", value: p.projectPath }),
    },
    "Add assignees (usernames) to an issue; it only adds, and cannot remove any existing assignee.",
    gitlabIssueGetSchema.extend({
      assigneeUsernames: z.array(z.string().min(1).max(255)).min(1).max(20),
    }),
    async (parsed) => {
      await setIssueAssignees(SET_ASSIGNEES_APPEND, parsed);
      return jsonResult({ ok: true, assignees: parsed.assigneeUsernames });
    },
  );

  // The inverse of gitlab_issue_assignees_add, by the same usernames: issueSetAssignees in REMOVE
  // mode is one server-side removal, so nobody assigned meanwhile is dropped by a stale list.
  registerWriteTool(
    "gitlab_issue_assignees_remove",
    {
      mutates: "gitlab.issue.assignees.remove",
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "repo", value: p.projectPath }),
    },
    "Remove assignees (usernames) from an issue in one atomic GraphQL call (issueSetAssignees, operationMode REMOVE); it removes only the usernames named, and cannot add or replace any assignee. projectPath is the project's full path (group/project), not a numeric id.",
    gitlabIssueGetSchema.extend({
      // GraphQL's `projectPath: ID!` is a full path; a numeric REST id would match no project.
      projectPath: projectPathArg.shape.projectPath
        .refine(
          (p) => !/^\d+$/.test(p),
          "projectPath must be the project's full path (group/project): GraphQL takes no numeric id",
        )
        .describe("the project's full path, e.g. group/repo (not a numeric id)"),
      assigneeUsernames: z.array(z.string().min(1).max(255)).min(1).max(20),
    }),
    async (parsed) => {
      await setIssueAssignees(SET_ASSIGNEES_REMOVE, parsed);
      return jsonResult({ ok: true, removed: parsed.assigneeUsernames });
    },
  );
}
