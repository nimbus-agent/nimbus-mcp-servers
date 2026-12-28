/** Branch, tag, ref and commit tools. */

import { z } from "zod";
import {
  commitRefCandidates,
  ghFetch,
  ghRepoPath,
  isSafeGhSlug,
  resolveCommitSha,
} from "../../../../shared/github-rest.ts";
import { mcpJsonResult as jsonResult, requireProcessEnv } from "../../../../shared/mcp-tool-kit.ts";
import { jsonInit } from "../../../../shared/rest-tool-kit.ts";
import type { GithubRegistrars } from "./registrars.ts";
import { gitRefSchema, repoSlugArgs } from "./rest-args.ts";

export function registerRefTools(kit: GithubRegistrars): void {
  const { reg, registerWriteTool, repoScope } = kit;

  const githubBranchDeleteSchema = repoSlugArgs.extend({
    branch: z.string().min(1).max(255),
  });

  registerWriteTool(
    "github_branch_delete",
    {
      mutates: "github.branch.delete",
      // The only GitHub mutation here that cannot be undone from its own result, so the ref's SHA is
      // captured BEFORE the delete. With it the branch can be recreated; without it the commit is
      // only reachable by reflog on someone's clone.
      recoverable: false,
      capturePreState: async (parsed) => {
        const token = requireProcessEnv("GITHUB_PAT");
        const ref = `heads/${parsed.branch}`;
        const res = await ghFetch(
          token,
          `${ghRepoPath(parsed.owner, parsed.repo)}/git/ref/${encodeURIComponent(ref)}`,
        );
        return { ref, resolved: res.ok, sha: res.json };
      },
      scopeTargetOf: (parsed) => ({ kind: "repo", value: `${parsed.owner}/${parsed.repo}` }),
    },
    "Delete a branch by ref name.",
    githubBranchDeleteSchema,
    async (parsed) => {
      const token = requireProcessEnv("GITHUB_PAT");
      const ref = `heads/${parsed.branch}`;
      const path = `${ghRepoPath(parsed.owner, parsed.repo)}/git/refs/${encodeURIComponent(ref)}`;
      const res = await ghFetch(token, path, { method: "DELETE" });
      if (!res.ok && res.status !== 204) {
        throw new Error(`GitHub ${String(res.status)}: ${res.text.slice(0, 300)}`);
      }
      return jsonResult({ ok: true, deleted: ref });
    },
  );

  const githubRefGetSchema = repoSlugArgs.extend({ ref: gitRefSchema });

  reg(
    "github_ref_get",
    "Resolve a branch, tag or commit to its commit SHA (a bare name is tried as a branch, then a tag; an annotated tag resolves to its commit). Returns {ref, kind: branch|tag|sha, sha}.",
    githubRefGetSchema,
    async (parsed) => {
      const token = requireProcessEnv("GITHUB_PAT");
      const { sha, kind } = await resolveCommitSha(token, parsed.owner, parsed.repo, parsed.ref);
      return jsonResult({ ref: parsed.ref, kind, sha });
    },
  );

  /** `owner/repo` as one string: exactly two safe slugs. */
  const repoFullSchema = z.string().refine((v) => {
    const parts = v.split("/");
    return parts.length === 2 && parts.every(isSafeGhSlug);
  }, "not an owner/repo name");

  const COMMIT_MESSAGE_LINE_MAX = 200;

  /** The first line of a commit message, clipped to 200 characters (code points, not UTF-16 halves). */
  function firstLine(message: unknown): string {
    const line = typeof message === "string" ? (message.split("\n")[0] ?? "").trimEnd() : "";
    return [...line].slice(0, COMMIT_MESSAGE_LINE_MAX).join("");
  }

  /**
   * Only what a tag's preview needs of `GET /commits/{ref}`
   * (https://docs.github.com/en/rest/commits/commits#get-a-commit): the sha, the first line of the
   * message, the author's name and date, and the parents' shas. The file list and diff are dropped.
   */
  function projectCommit(raw: unknown): Record<string, unknown> {
    const c = raw as {
      sha?: unknown;
      commit?: { message?: unknown; author?: { name?: unknown; date?: unknown } };
      parents?: unknown;
    } | null;
    if (c === null || typeof c.sha !== "string") throw new Error("GitHub returned no commit");
    const parents = Array.isArray(c.parents)
      ? c.parents
          .map((p) => (p as { sha?: unknown } | null)?.sha)
          .filter((s): s is string => typeof s === "string")
      : [];
    return {
      sha: c.sha,
      message: firstLine(c.commit?.message),
      authorName: c.commit?.author?.name,
      authorDate: c.commit?.author?.date,
      parents,
    };
  }

  reg(
    "github_commit_get",
    "Get one commit by sha, branch or tag: {sha, message (first line, at most 200 characters), authorName, authorDate, parents:[sha]}. The before-state of github_tag_create. A bare name is tried as a branch, then a tag; an unknown ref is 'commit not found'.",
    z.object({ repoFull: repoFullSchema, ref: gitRefSchema }),
    async (parsed) => {
      const token = requireProcessEnv("GITHUB_PAT");
      const [owner = "", repo = ""] = parsed.repoFull.split("/");
      for (const name of commitRefCandidates(parsed.ref)) {
        const segments = name.split("/").map(encodeURIComponent).join("/");
        const res = await ghFetch(token, `${ghRepoPath(owner, repo)}/commits/${segments}`); // NOSONAR S9382: candidates are tried in order and the first hit wins.
        // A missing ref is a 404, or a 422 "No commit found for SHA" (the commits endpoint's reply
        // for a name it cannot resolve); a 422 with any other message is a real error.
        if (res.status === 404 || (res.status === 422 && /no commit found/i.test(res.text)))
          continue;
        if (!res.ok) throw new Error(`GitHub ${String(res.status)}: ${res.text.slice(0, 300)}`);
        return jsonResult(projectCommit(res.json));
      }
      throw new Error("commit not found");
    },
  );

  const githubBranchCreateSchema = repoSlugArgs.extend({
    branch: gitRefSchema,
    fromRef: gitRefSchema,
    expectedSha: z
      .string()
      .regex(/^[0-9a-f]{40}$/i)
      .optional(),
  });

  registerWriteTool(
    "github_branch_create",
    // A new ref is undone by github_branch_delete, so there is nothing to capture first.
    { mutates: "github.branch.create", recoverable: true, scopeTargetOf: repoScope },
    "Create a branch from a branch, tag or commit (fromRef). If expectedSha is given and fromRef now resolves to a different commit, nothing is created.",
    githubBranchCreateSchema,
    async (parsed) => {
      const token = requireProcessEnv("GITHUB_PAT");
      const { sha } = await resolveCommitSha(token, parsed.owner, parsed.repo, parsed.fromRef);
      if (parsed.expectedSha !== undefined && parsed.expectedSha.toLowerCase() !== sha) {
        throw new Error(`fromRef resolves to ${sha}, not the approved ${parsed.expectedSha}`);
      }
      const ref = `refs/heads/${parsed.branch}`;
      const res = await ghFetch(
        token,
        `${ghRepoPath(parsed.owner, parsed.repo)}/git/refs`,
        jsonInit("POST", { ref, sha }),
      );
      if (!res.ok) {
        throw new Error(`GitHub ${String(res.status)}: ${res.text.slice(0, 300)}`);
      }
      return jsonResult({ ok: true, ref, sha, fromRef: parsed.fromRef });
    },
  );
}

export function registerTagTools(kit: GithubRegistrars): void {
  const { reg, registerGithubWriteTool } = kit;

  const githubTagCreateSchema = repoSlugArgs.extend({
    tag: z.string().min(1).max(255),
    sha: z.string().min(7).max(40),
  });

  registerGithubWriteTool(
    "github_tag_create",
    { mutates: "github.tag.create", recoverable: true },
    "Create a lightweight tag pointing at a commit SHA.",
    githubTagCreateSchema,
    (parsed) => `${ghRepoPath(parsed.owner, parsed.repo)}/git/refs`,
    (parsed) => jsonInit("POST", { ref: `refs/tags/${parsed.tag}`, sha: parsed.sha }),
  );

  const githubCommitPushSchema = repoSlugArgs.extend({
    branch: z.string().min(1).optional(),
  });

  reg(
    "github_commit_push",
    "Push commits is not available via this tool — use local git with your own remote credentials (requires HITL repo.commit.push if ever implemented).",
    githubCommitPushSchema,
    () =>
      Promise.resolve(
        jsonResult({
          code: "NOT_IMPLEMENTED",
          message:
            "Pushing commits requires local git and is not executed by this MCP server. Clone the repo and push with git.",
        }),
      ),
  );
}
