/** Reading files at a ref. */

import { z } from "zod";
import { commitFilePathSchema } from "../../../../shared/commit-files.ts";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import { type GitlabFileRead, readGitlabFilesAt, refCommit } from "../gitlab-files.ts";
import { gitlabRefSchema, projectPathArg, READ_LIMIT } from "./args.ts";
import type { GitlabRegistrars } from "./registrars.ts";
import { gitlabGet } from "./rest.ts";

/** What a read tool reports for one file; `content` only for text. */
function fileView(f: GitlabFileRead): Record<string, unknown> {
  if (!f.exists) return { path: f.path, exists: false };
  const base = {
    path: f.path,
    exists: true,
    lastCommitId: f.lastCommitId,
    executable: f.executable,
    size: f.size,
  };
  return f.kind === "text" ? { ...base, content: f.content } : { ...base, withheld: f.kind };
}

export function registerFileTools(kit: GitlabRegistrars): void {
  const { reg } = kit;

  reg(
    "gitlab_files_get",
    'Read up to 50 files at a branch, tag or commit: {ref, headSha, files:[{path, exists, lastCommitId, executable, size, content}]}. A binary or over-192-KiB file is reported with `withheld` instead of content, and the content of all the files together is capped at 192 KiB: the first file that does not fit, and every file after it, is reported with `withheld: "budget"` and no content.',
    projectPathArg.extend({
      ref: gitlabRefSchema,
      paths: z.array(commitFilePathSchema).min(1).max(50),
    }),
    async (parsed) => {
      const get = gitlabGet();
      const project = encodeURIComponent(parsed.projectPath);
      const sha = await refCommit(get, project, parsed.ref);
      const files = await readGitlabFilesAt(
        get,
        project,
        sha,
        parsed.paths,
        READ_LIMIT,
        READ_LIMIT,
      );
      return jsonResult({ ref: parsed.ref, headSha: sha, files: files.map(fileView) });
    },
  );
}
