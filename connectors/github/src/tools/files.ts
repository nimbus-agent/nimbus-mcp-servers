/** Reading files at a ref. */

import { z } from "zod";
import { commitFilePathSchema } from "../../../../shared/commit-files.ts";
import { type GithubFileRead, readGithubFilesAt } from "../../../../shared/github-files.ts";
import { resolveCommitSha } from "../../../../shared/github-rest.ts";
import { mcpJsonResult as jsonResult, requireProcessEnv } from "../../../../shared/mcp-tool-kit.ts";
import type { GithubRegistrars } from "./registrars.ts";
import { gitRefSchema, READ_LIMIT, repoSlugArgs } from "./rest-args.ts";

/** What a read tool reports for one file; `content` only for text. */
function fileView(f: GithubFileRead): Record<string, unknown> {
  if (!f.exists) return { path: f.path, exists: false };
  const base = { path: f.path, exists: true, mode: f.mode, sha: f.sha, size: f.size };
  if (f.kind === "text") return { ...base, content: f.content };
  return { ...base, withheld: f.kind };
}

export function registerFileTools(kit: GithubRegistrars): void {
  const { reg } = kit;

  reg(
    "github_files_get",
    'Read up to 50 files at a branch, tag or commit: {ref, headSha, files:[{path, exists, mode, sha, size, content}]}. A binary, symlink, submodule or over-192-KiB file is reported with its sha and `withheld` instead of content, and the content of all the files together is capped at 192 KiB: the first file that does not fit, and every file after it, is reported with `withheld: "budget"` and no content.',
    repoSlugArgs.extend({
      ref: gitRefSchema,
      paths: z.array(commitFilePathSchema).min(1).max(50),
    }),
    async (parsed) => {
      const token = requireProcessEnv("GITHUB_PAT");
      const { sha } = await resolveCommitSha(token, parsed.owner, parsed.repo, parsed.ref);
      const { files } = await readGithubFilesAt(
        token,
        parsed.owner,
        parsed.repo,
        sha,
        parsed.paths,
        { withContent: true, maxReadBytes: READ_LIMIT, totalBudget: READ_LIMIT },
      );
      return jsonResult({ ref: parsed.ref, headSha: sha, files: files.map(fileView) });
    },
  );
}
