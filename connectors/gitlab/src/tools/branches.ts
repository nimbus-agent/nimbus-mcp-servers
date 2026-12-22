/** Branch creation. */

import { z } from "zod";
import { mcpJsonResultIfOk, requireProcessEnv } from "../../../../shared/mcp-tool-kit.ts";
import { FULL_SHA, gitlabRefSchema, projectPathArg } from "./args.ts";
import type { GitlabRegistrars } from "./registrars.ts";
import { glFetch, listUrl } from "./rest.ts";

export function registerBranchTools(kit: GitlabRegistrars): void {
  const { registerWriteTool } = kit;

  registerWriteTool(
    "gitlab_branch_create",
    // A new branch is undone by deleting it, so nothing needs capturing first.
    {
      mutates: "gitlab.branch.create",
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "repo", value: p.projectPath }),
    },
    "Create a branch from a branch, tag or commit (fromRef). If expectedSha (40 hex) is given, fromRef is first resolved to a commit: when that commit is not expectedSha nothing is created, otherwise the branch is created from exactly that commit.",
    projectPathArg.extend({
      branch: gitlabRefSchema,
      fromRef: gitlabRefSchema,
      expectedSha: z.string().regex(FULL_SHA).optional(),
    }),
    async (parsed) => {
      const token = requireProcessEnv("GITLAB_PAT");
      const project = encodeURIComponent(parsed.projectPath);
      let ref = parsed.fromRef;
      if (parsed.expectedSha !== undefined) {
        // https://docs.gitlab.com/api/commits/#get-a-single-commit — `sha` is a hash or a branch or
        // tag name; the response's `id` is the full commit hash.
        const commit = await glFetch(
          token,
          `/projects/${project}/repository/commits/${encodeURIComponent(parsed.fromRef)}`,
        );
        const id = (commit.json as { id?: unknown } | null)?.id;
        if (!commit.ok || typeof id !== "string" || !FULL_SHA.test(id)) {
          throw new Error(`GitLab ${String(commit.status)}: ${commit.text.slice(0, 300)}`);
        }
        if (id.toLowerCase() !== parsed.expectedSha.toLowerCase()) {
          throw new Error(`fromRef resolves to ${id}, not the approved ${parsed.expectedSha}`);
        }
        ref = id.toLowerCase();
      }
      const res = await glFetch(
        token,
        listUrl(`/projects/${project}/repository/branches`, (q) => {
          q.set("branch", parsed.branch);
          q.set("ref", ref);
        }),
        { method: "POST" },
      );
      return mcpJsonResultIfOk("GitLab", res);
    },
  );
}
