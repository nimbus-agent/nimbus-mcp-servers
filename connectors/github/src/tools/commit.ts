/** Committing files: the prepare step an approval is shown, and the commit bound to it. */

import { z } from "zod";
import {
  assertCombinedSize,
  assertCommitFiles,
  COMMIT_MAX_FILES,
  commitFilesSchema,
  fullShaSchema,
  notOverwritable,
} from "../../../../shared/commit-files.ts";
import { readGithubFilesAt } from "../../../../shared/github-files.ts";
import { ghFetch, ghRepoPath, resolveCommitSha } from "../../../../shared/github-rest.ts";
import { mcpJsonResult as jsonResult, requireProcessEnv } from "../../../../shared/mcp-tool-kit.ts";
import { jsonInit } from "../../../../shared/rest-tool-kit.ts";
import type { GithubRegistrars } from "./registrars.ts";
import { gitRefSchema, READ_LIMIT, repoSlugArgs } from "./rest-args.ts";

/** The commit a branch points at now. A bare name is NOT tried as a tag: the commit lands on a branch. */
async function branchHead(
  token: string,
  p: { owner: string; repo: string; branch: string },
): Promise<string> {
  return (await resolveCommitSha(token, p.owner, p.repo, `heads/${p.branch}`)).sha;
}

export function registerCommitTools(kit: GithubRegistrars): void {
  const { registerPrepareTool, registerWriteTool, repoScope } = kit;

  const githubCommitInputSchema = repoSlugArgs.extend({
    branch: gitRefSchema,
    files: commitFilesSchema,
  });

  registerPrepareTool(
    "github_commit_prepare",
    { scopeTargetOf: repoScope },
    `Read the state a github_file_commit is bound to: the branch head and, for each file, whether it exists, its mode, blob sha and current content. Refuses (no truncation) a commit that touches more than ${String(COMMIT_MAX_FILES)} files or whose old and new content together exceed 192 KiB, and any existing file that is not a text file. Takes the commit's own owner, repo, branch and files.`,
    githubCommitInputSchema,
    async (parsed) => {
      assertCommitFiles(parsed.files);
      const token = requireProcessEnv("GITHUB_PAT");
      const head = await branchHead(token, parsed);
      const { files: read } = await readGithubFilesAt(
        token,
        parsed.owner,
        parsed.repo,
        head,
        parsed.files.map((f) => f.path),
        { withContent: true, maxReadBytes: READ_LIMIT },
      );
      let oldBytes = 0;
      const files = read.map((f) => {
        if (!f.exists) return { path: f.path, exists: false, mode: "100644" };
        if (f.kind !== "text") throw notOverwritable(f.path);
        oldBytes += f.size;
        return { path: f.path, exists: true, mode: f.mode, oldSha: f.sha, oldContent: f.content };
      });
      assertCombinedSize(oldBytes, parsed.files);
      return jsonResult({ headSha: head, files });
    },
  );

  registerWriteTool(
    "github_file_commit",
    {
      mutates: "github.file.commit",
      // A commit moves a branch; the inverse needs the head and the old blob shas, captured first.
      recoverable: false,
      capturePreState: async (parsed) => {
        const token = requireProcessEnv("GITHUB_PAT");
        const head = await branchHead(token, parsed);
        const { files: read } = await readGithubFilesAt(
          token,
          parsed.owner,
          parsed.repo,
          head,
          parsed.files.map((f) => f.path),
          { withContent: false, maxReadBytes: READ_LIMIT },
        );
        return {
          branch: parsed.branch,
          headSha: head,
          files: read.map((f) => ({ path: f.path, oldSha: f.exists ? f.sha : null })),
        };
      },
      scopeTargetOf: repoScope,
    },
    "Commit one or more whole text files to a branch as ONE commit, but only if the branch head is still expectedHeadSha (the head the owner approved); never forced. Existing files keep their mode, new files are 100644. No deletes, no mode changes.",
    githubCommitInputSchema.extend({
      message: z.string().min(1).max(5000),
      expectedHeadSha: fullShaSchema,
    }),
    async (parsed) => {
      assertCommitFiles(parsed.files);
      const token = requireProcessEnv("GITHUB_PAT");
      const expected = parsed.expectedHeadSha.toLowerCase();
      // 1. The head AGAIN: the approval was for this commit, not for whatever the branch became.
      const head = await branchHead(token, parsed);
      if (head !== expected) {
        throw new Error(`branch head is ${head}, not the approved ${expected}`);
      }
      // 2. Existing modes and sizes from the tree at that head; the blob is read too, only to refuse a
      // binary file (its content is not otherwise needed).
      const { treeSha: baseTree, files: existing } = await readGithubFilesAt(
        token,
        parsed.owner,
        parsed.repo,
        head,
        parsed.files.map((f) => f.path),
        { withContent: true, maxReadBytes: READ_LIMIT },
      );
      let oldBytes = 0;
      const modes = new Map<string, string>();
      for (const f of existing) {
        if (!f.exists) continue;
        if (f.kind !== "text") throw notOverwritable(f.path);
        oldBytes += f.size;
        modes.set(f.path, f.mode);
      }
      assertCombinedSize(oldBytes, parsed.files);
      const base = ghRepoPath(parsed.owner, parsed.repo);
      const post = async (path: string, body: unknown): Promise<Record<string, unknown>> => {
        const res = await ghFetch(token, `${base}${path}`, jsonInit("POST", body));
        const json = res.json as Record<string, unknown> | null;
        if (!res.ok || json === null || typeof json["sha"] !== "string") {
          throw new Error(`GitHub ${String(res.status)}: ${res.text.slice(0, 300)}`);
        }
        return json;
      };
      // 3. One blob per file, then one tree on top of the head's tree, then one commit.
      const treeEntries: { path: string; mode: string; type: "blob"; sha: string }[] = [];
      for (const f of parsed.files) {
        const blob = await post("/git/blobs", { content: f.content, encoding: "utf-8" }); // NOSONAR S9382: sequential on purpose; a failed blob stops the commit before any tree exists.
        treeEntries.push({
          path: f.path,
          mode: modes.get(f.path) ?? "100644",
          type: "blob",
          sha: String(blob["sha"]),
        });
      }
      const tree = await post("/git/trees", { base_tree: baseTree, tree: treeEntries });
      const commit = await post("/git/commits", {
        message: parsed.message,
        tree: String(tree["sha"]),
        parents: [head],
      });
      // 4. Move the branch, fast-forward only. A moved head or a refusal is a 409 or a 422.
      const refPath = parsed.branch.split("/").map(encodeURIComponent).join("/");
      const moved = await ghFetch(
        token,
        `${base}/git/refs/heads/${refPath}`,
        jsonInit("PATCH", { sha: String(commit["sha"]), force: false }),
      );
      if (!moved.ok) {
        const why =
          moved.status === 409 || moved.status === 422 ? "head moved or ref update refused: " : "";
        throw new Error(`GitHub ${String(moved.status)}: ${why}${moved.text.slice(0, 300)}`);
      }
      return jsonResult({
        ok: true,
        commitSha: String(commit["sha"]),
        branch: parsed.branch,
        parent: head,
      });
    },
  );
}
