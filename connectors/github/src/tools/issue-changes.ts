/** Tools that change an existing issue: labels, assignees, state, title and body. */

import { z } from "zod";
import { ghFetch } from "../../../../shared/github-rest.ts";
import { mcpJsonResult as jsonResult, requireProcessEnv } from "../../../../shared/mcp-tool-kit.ts";
import { jsonInit } from "../../../../shared/rest-tool-kit.ts";
import { githubIssueNumberSchema, issuePath } from "./issues.ts";
import type { GithubRegistrars } from "./registrars.ts";

export function registerIssueChangeTools(kit: GithubRegistrars): void {
  const { registerGithubWriteTool, registerWriteTool, repoScope } = kit;

  registerGithubWriteTool(
    "github_issue_labels_add",
    { mutates: "github.issue.labels.add", recoverable: true },
    "Add labels to an issue or pull request; a label that does not exist yet is created in the repository. It only adds, and cannot remove or replace any existing label.",
    githubIssueNumberSchema.extend({
      labels: z.array(z.string().min(1).max(50)).min(1).max(100),
    }),
    (parsed) => `${issuePath(parsed)}/labels`,
    (parsed) => jsonInit("POST", { labels: parsed.labels }),
  );

  registerGithubWriteTool(
    "github_issue_assignees_add",
    { mutates: "github.issue.assignees.add", recoverable: true },
    "Add assignees to an issue or pull request; it only adds, and cannot remove any existing assignee.",
    githubIssueNumberSchema.extend({
      assignees: z.array(z.string().min(1).max(39)).min(1).max(10),
    }),
    (parsed) => `${issuePath(parsed)}/assignees`,
    (parsed) => jsonInit("POST", { assignees: parsed.assignees }),
  );

  registerGithubWriteTool(
    "github_issue_state_set",
    { mutates: "github.issue.state.set", recoverable: true },
    "Open or close an issue (state open or closed); given a pull request number it closes or reopens that pull request. It changes only the state and can be reversed by setting it back.",
    githubIssueNumberSchema.extend({ state: z.enum(["open", "closed"]) }),
    issuePath,
    (parsed) => jsonInit("PATCH", { state: parsed.state }),
  );

  /** A label name that reaches a URL path segment: encoded, and never a dot segment a URL parser collapses. */
  const labelInPathSchema = z
    .string()
    .min(1)
    .max(50)
    .refine((l) => l !== "." && l !== "..", "a label name cannot be . or ..");

  registerWriteTool(
    "github_issue_labels_remove",
    { mutates: "github.issue.labels.remove", recoverable: true, scopeTargetOf: repoScope },
    "Remove labels from an issue or pull request, one request per label in the order given. It removes only the labels named, never deletes a label from the repository, and adds nothing. It stops at the first label GitHub refuses (one not on the issue is refused with a 404), and the error names the labels already removed.",
    githubIssueNumberSchema.extend({
      labels: z
        .array(labelInPathSchema)
        .min(1)
        .max(100)
        .refine((l) => new Set(l).size === l.length, "a label is named twice"),
    }),
    async (parsed) => {
      const token = requireProcessEnv("GITHUB_PAT");
      const removed: string[] = [];
      let remaining: unknown = null;
      for (const label of parsed.labels) {
        const path = `${issuePath(parsed)}/labels/${encodeURIComponent(label)}`;
        let res: Awaited<ReturnType<typeof ghFetch>>;
        try {
          res = await ghFetch(token, path, { method: "DELETE" }); // NOSONAR S9382: sequential on purpose; the first refusal stops the rest.
        } catch (e) {
          // A thrown request (a refused redirect, a timeout) may still have reached GitHub.
          const why = e instanceof Error ? e.message : String(e);
          throw new Error(
            `removing label "${label}" failed (already removed: ${JSON.stringify(removed)}; "${label}" may or may not have been removed): ${why.slice(0, 300)}`,
          );
        }
        if (!res.ok) {
          throw new Error(
            `GitHub ${String(res.status)} removing label "${label}" (already removed: ${JSON.stringify(removed)}): ${res.text.slice(0, 300)}`,
          );
        }
        removed.push(label);
        remaining = res.json;
      }
      return jsonResult({ ok: true, removed, labels: remaining });
    },
  );

  registerGithubWriteTool(
    "github_issue_assignees_remove",
    { mutates: "github.issue.assignees.remove", recoverable: true },
    "Remove assignees from an issue or pull request; it removes only the logins named and adds nobody. A login that is not assigned is ignored by GitHub.",
    githubIssueNumberSchema.extend({
      assignees: z.array(z.string().min(1).max(39)).min(1).max(10),
    }),
    (parsed) => `${issuePath(parsed)}/assignees`,
    (parsed) => jsonInit("DELETE", { assignees: parsed.assignees }),
  );

  // A plain object, not a `.refine()`d one: the registrar passes `.shape` as the MCP inputSchema and a
  // refined object has none. The at-least-one check is `refuseBefore` (standalone) and the handler's.
  const githubIssueUpdateSchema = githubIssueNumberSchema.extend({
    title: z.string().min(1).max(500).optional(),
    body: z.string().max(65_000).optional(),
  });

  const issueUpdateProblem = (p: {
    title?: string | undefined;
    body?: string | undefined;
  }): string | undefined =>
    p.title === undefined && p.body === undefined
      ? "github_issue_update needs at least one of title, body"
      : undefined;

  registerGithubWriteTool(
    "github_issue_update",
    {
      mutates: "github.issue.update",
      // An edit overwrites text; its inverse needs the old text, so capture it first.
      recoverable: false,
      capturePreState: async (parsed) => {
        const token = requireProcessEnv("GITHUB_PAT");
        const res = await ghFetch(token, issuePath(parsed));
        const issue = res.json as { title?: unknown; body?: unknown } | null;
        if (!res.ok || issue === null) return { resolved: false, status: res.status };
        return { title: issue.title, body: issue.body };
      },
      refuseBefore: issueUpdateProblem,
    },
    "Edit an issue's or a pull request's title or body (at least one); pull requests are issues to GitHub. It never changes the state, labels or assignees.",
    githubIssueUpdateSchema,
    issuePath,
    (parsed) => {
      const problem = issueUpdateProblem(parsed);
      if (problem !== undefined) throw new Error(problem);
      return jsonInit("PATCH", {
        ...(parsed.title === undefined ? {} : { title: parsed.title }),
        ...(parsed.body === undefined ? {} : { body: parsed.body }),
      });
    },
  );
}
