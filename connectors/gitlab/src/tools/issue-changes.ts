/** Tools that change an existing issue: labels, state, title and description. */

import { z } from "zod";
import { requireProcessEnv } from "../../../../shared/mcp-tool-kit.ts";
import { jsonInit } from "../../../../shared/rest-tool-kit.ts";
import { gitlabIssueGetSchema, issuePath, labelSchema } from "./args.ts";
import type { GitlabRegistrars } from "./registrars.ts";
import { glFetch } from "./rest.ts";

export function registerIssueLabelTools(kit: GitlabRegistrars): void {
  const { registerGitlabWriteTool } = kit;

  registerGitlabWriteTool(
    "gitlab_issue_labels_add",
    { mutates: "gitlab.issue.labels.add", recoverable: true },
    "Add labels to an issue; it only adds, and cannot remove or replace any existing label.",
    gitlabIssueGetSchema.extend({ labels: z.array(labelSchema).min(1).max(50) }),
    issuePath,
    (parsed) => jsonInit("PUT", { add_labels: parsed.labels.join(",") }),
  );

  registerGitlabWriteTool(
    "gitlab_issue_labels_remove",
    { mutates: "gitlab.issue.labels.remove", recoverable: true },
    "Remove labels from an issue; it removes only the labels named, adds none, and never deletes a label from the project. A label not on the issue is ignored by GitLab.",
    gitlabIssueGetSchema.extend({ labels: z.array(labelSchema).min(1).max(50) }),
    issuePath,
    (parsed) => jsonInit("PUT", { remove_labels: parsed.labels.join(",") }),
  );
}

export function registerIssueEditTools(kit: GitlabRegistrars): void {
  const { registerGitlabWriteTool } = kit;

  registerGitlabWriteTool(
    "gitlab_issue_state_set",
    { mutates: "gitlab.issue.state.set", recoverable: true },
    "Close or reopen an issue (stateEvent close or reopen); it changes only the state and can be reversed.",
    gitlabIssueGetSchema.extend({ stateEvent: z.enum(["close", "reopen"]) }),
    issuePath,
    (parsed) => jsonInit("PUT", { state_event: parsed.stateEvent }),
  );

  // A plain object, not a `.refine()`d one: the registrar passes `.shape` as the MCP inputSchema and a
  // refined object has none. The at-least-one check is `refuseBefore` (standalone) and the handler's.
  // GitLab runs quick actions (`/close`, `/assign @x`) in a description on update, which would make a
  // text edit a state, assignee or label change. Any line that starts with one is refused, inside a
  // fenced code block too: whether GitLab skips those is not something its docs let us rely on.
  const quickActionProblem = (description: string): string | undefined => {
    const lines = description.split(/\r?\n/);
    for (const [i, line] of lines.entries()) {
      const action = /^\s*\/([A-Za-z][\w-]*)/.exec(line)?.[1];
      if (action !== undefined) {
        return `description line ${String(i + 1)} starts with a GitLab quick action (/${action}), which GitLab would run; wrap it in backticks to keep it as text`;
      }
    }
    return undefined;
  };

  const issueUpdateProblem = (p: {
    title?: string | undefined;
    description?: string | undefined;
  }): string | undefined => {
    if (p.title === undefined && p.description === undefined) {
      return "gitlab_issue_update needs at least one of title, description";
    }
    return p.description === undefined ? undefined : quickActionProblem(p.description);
  };

  registerGitlabWriteTool(
    "gitlab_issue_update",
    {
      mutates: "gitlab.issue.update",
      // An edit overwrites text; its inverse needs the old text, so capture it first.
      recoverable: false,
      capturePreState: async (parsed) => {
        const token = requireProcessEnv("GITLAB_PAT");
        const res = await glFetch(token, issuePath(parsed));
        const issue = res.json as { title?: unknown; description?: unknown } | null;
        if (!res.ok || issue === null) return { resolved: false, status: res.status };
        return { title: issue.title, description: issue.description };
      },
      refuseBefore: issueUpdateProblem,
    },
    "Edit an issue's title or description (at least one). It never changes the state, labels or assignees: a description line that starts with a GitLab quick action (such as /close), even inside a code block, is refused; wrap it in backticks to keep it as text.",
    gitlabIssueGetSchema.extend({
      title: z.string().min(1).max(255).optional(),
      description: z.string().max(65_000).optional(),
    }),
    issuePath,
    (parsed) => {
      const problem = issueUpdateProblem(parsed);
      if (problem !== undefined) throw new Error(problem);
      return jsonInit("PUT", {
        ...(parsed.title === undefined ? {} : { title: parsed.title }),
        ...(parsed.description === undefined ? {} : { description: parsed.description }),
      });
    },
  );
}
