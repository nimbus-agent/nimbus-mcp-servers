/** The argument shapes and request pieces several GitLab tool modules share. */

import { z } from "zod";
import { isSafeGitRef } from "../../../../shared/github-rest.ts";

/**
 * A project reference that reaches a URL path: a numeric id, or `/`-separated segments of
 * `[A-Za-z0-9._-]`, none of them `.` or `..` (a URL parser collapses those out of the path).
 */
function isSafeProjectPath(p: string): boolean {
  return p.split("/").every((seg) => /^[A-Za-z0-9._-]+$/.test(seg) && seg !== "." && seg !== "..");
}

export const projectPathArg = z.object({
  projectPath: z
    .string()
    .refine(isSafeProjectPath, "not a valid project path or numeric id")
    .describe("URL-encoded path or numeric project id, e.g. group/repo"),
});

export const gitlabMrGetSchema = projectPathArg.extend({
  mergeRequestIid: z.number().int().min(1),
});

export const FULL_SHA = /^[0-9a-f]{40}$/i;

export const gitlabIssueGetSchema = projectPathArg.extend({
  issueIid: z.number().int().min(1),
});

/** One label: GitLab joins a label list with commas, so a comma inside one would split it in two. */
export const labelSchema = z
  .string()
  .min(1)
  .max(255)
  .refine((l) => !l.includes(","), "a label cannot contain a comma");

export const assigneeIdSchema = z.number().int().min(1);

export const noteBodySchema = z.string().min(1).max(65_000);

export const issuePath = (p: { projectPath: string; issueIid: number }): string =>
  `/projects/${encodeURIComponent(p.projectPath)}/issues/${String(p.issueIid)}`;

export const jsonBody = (method: "POST" | "PUT", body: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

/**
 * A branch or ref name placed in a URL and sent to GitLab: the same rule as GitHub's
 * (`isSafeGitRef`, ASCII only, so no format, control or surrogate character can pass).
 */
export const gitlabRefSchema = z
  .string()
  .min(1)
  .max(255)
  .refine(isSafeGitRef, "not a valid branch or ref name");

/** The most bytes a file read may load: what one commit may carry. */
export { COMMIT_MAX_COMBINED_BYTES as READ_LIMIT } from "../../../../shared/commit-files.ts";

/** A project list query: which states to show, then paging. */
export function projectListSchema<const S extends readonly [string, ...string[]]>(states: S) {
  return projectPathArg.extend({
    state: z.enum(states).optional(),
    perPage: z.number().int().min(1).max(100).optional(),
    page: z.number().int().min(1).optional(),
  });
}
