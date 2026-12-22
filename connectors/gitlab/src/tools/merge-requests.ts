/** Merge request tools: read, merge, comment, open and edit. */

import { z } from "zod";
import { requireProcessEnv } from "../../../../shared/mcp-tool-kit.ts";
import { FULL_SHA, gitlabMrGetSchema, jsonBody, noteBodySchema, projectPathArg } from "./args.ts";
import type { GitlabRegistrars } from "./registrars.ts";
import { glFetch, stateListUrl } from "./rest.ts";

export function registerMergeRequestTools(kit: GitlabRegistrars): void {
  const { registerGitlabTool, registerGitlabWriteTool } = kit;

  const gitlabMrListSchema = projectPathArg.extend({
    state: z.enum(["opened", "closed", "locked", "merged", "all"]).optional(),
    perPage: z.number().int().min(1).max(100).optional(),
    page: z.number().int().min(1).optional(),
  });

  registerGitlabTool(
    "gitlab_mr_list",
    "List merge requests for a project.",
    gitlabMrListSchema,
    stateListUrl("merge_requests"),
  );

  registerGitlabTool(
    "gitlab_mr_get",
    "Get a single merge request by IID.",
    gitlabMrGetSchema,
    (parsed) =>
      `/projects/${encodeURIComponent(parsed.projectPath)}/merge_requests/${String(parsed.mergeRequestIid)}`,
  );

  const gitlabMrMergeSchema = projectPathArg.extend({
    mergeRequestIid: z.number().int().min(1),
    mergeCommitMessage: z.string().max(10_000).optional(),
    squash: z.boolean().optional(),
    shouldRemoveSourceBranch: z.boolean().optional(),
    sha: z.string().regex(FULL_SHA, "a full 40-hex commit sha").optional(),
  });

  registerGitlabWriteTool(
    "gitlab_mr_merge",
    {
      mutates: "gitlab.mr.merge",
      recoverable: true,
    },
    "Merge a merge request. If `sha` (40 hex) is given it is sent as the API's `sha` parameter, and GitLab fails the merge when the source branch head is no longer that commit (https://docs.gitlab.com/api/merge_requests/#merge-a-merge-request).",
    gitlabMrMergeSchema,
    (parsed) =>
      `/projects/${encodeURIComponent(parsed.projectPath)}/merge_requests/${String(parsed.mergeRequestIid)}/merge`,
    (parsed) => {
      const body: Record<string, unknown> = {};
      if (parsed.mergeCommitMessage !== undefined) {
        body["merge_commit_message"] = parsed.mergeCommitMessage;
      }
      if (parsed.squash !== undefined) {
        body["squash"] = parsed.squash;
      }
      if (parsed.shouldRemoveSourceBranch !== undefined) {
        body["should_remove_source_branch"] = parsed.shouldRemoveSourceBranch;
      }
      if (parsed.sha !== undefined) {
        body["sha"] = parsed.sha;
      }
      return {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      };
    },
  );
}

export function registerMergeRequestNoteTools(kit: GitlabRegistrars): void {
  const { registerGitlabWriteTool } = kit;

  registerGitlabWriteTool(
    "gitlab_mr_note_create",
    { mutates: "gitlab.mr.note.create", recoverable: true },
    "Add a comment (note) to a merge request; it posts as the authenticated user and changes nothing else.",
    gitlabMrGetSchema.extend({ body: noteBodySchema }),
    (parsed) =>
      `/projects/${encodeURIComponent(parsed.projectPath)}/merge_requests/${String(parsed.mergeRequestIid)}/notes`,
    (parsed) => jsonBody("POST", { body: parsed.body }),
  );
}

export function registerMergeRequestAuthoringTools(kit: GitlabRegistrars): void {
  const { registerGitlabWriteTool } = kit;

  /**
   * A branch name that goes in a JSON body: GitLab's own rules apply, but a format (invisible or
   * bidi), control or lone-surrogate character is refused, so an approval prompt shows what is sent.
   */
  const branchNameSchema = z
    .string()
    .min(1)
    .max(255)
    .refine(
      (v) => !/[\p{Cf}\p{Cc}\p{Cs}]/u.test(v),
      "branch name has an invisible or control character",
    );

  registerGitlabWriteTool(
    "gitlab_mr_create",
    { mutates: "gitlab.mr.create", recoverable: true },
    "Open a merge request from sourceBranch into targetBranch. Title and description are sent exactly as given.",
    projectPathArg.extend({
      sourceBranch: branchNameSchema,
      targetBranch: branchNameSchema,
      title: z.string().min(1).max(255),
      description: z.string().max(65_000).optional(),
    }),
    (parsed) => `/projects/${encodeURIComponent(parsed.projectPath)}/merge_requests`,
    (parsed) =>
      jsonBody("POST", {
        source_branch: parsed.sourceBranch,
        target_branch: parsed.targetBranch,
        title: parsed.title,
        ...(parsed.description === undefined ? {} : { description: parsed.description }),
      }),
  );

  // A plain object, not a `.refine()`d one: the registrar passes `.shape` as the MCP inputSchema and a
  // refined object has none. The at-least-one check is the handler's.
  const mrPath = (p: { projectPath: string; mergeRequestIid: number }): string =>
    `/projects/${encodeURIComponent(p.projectPath)}/merge_requests/${String(p.mergeRequestIid)}`;

  registerGitlabWriteTool(
    "gitlab_mr_update",
    {
      mutates: "gitlab.mr.update",
      // An edit overwrites text; its inverse needs the old text, so capture it first.
      recoverable: false,
      capturePreState: async (parsed) => {
        const token = requireProcessEnv("GITLAB_PAT");
        const res = await glFetch(token, mrPath(parsed));
        const mr = res.json as {
          title?: unknown;
          description?: unknown;
          target_branch?: unknown;
        } | null;
        if (!res.ok || mr === null) return { resolved: false, status: res.status };
        return { title: mr.title, description: mr.description, target_branch: mr.target_branch };
      },
    },
    "Edit a merge request's title, description or target branch (at least one). It never closes, reopens or merges it.",
    gitlabMrGetSchema.extend({
      title: z.string().min(1).max(255).optional(),
      description: z.string().max(65_000).optional(),
      targetBranch: branchNameSchema.optional(),
    }),
    mrPath,
    (parsed) => {
      if (
        parsed.title === undefined &&
        parsed.description === undefined &&
        parsed.targetBranch === undefined
      ) {
        throw new Error("gitlab_mr_update needs at least one of title, description, targetBranch");
      }
      return jsonBody("PUT", {
        ...(parsed.title === undefined ? {} : { title: parsed.title }),
        ...(parsed.description === undefined ? {} : { description: parsed.description }),
        ...(parsed.targetBranch === undefined ? {} : { target_branch: parsed.targetBranch }),
      });
    },
  );
}
