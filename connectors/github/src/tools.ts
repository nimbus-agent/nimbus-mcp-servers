import { z } from "zod";
import {
  assertCombinedSize,
  assertCommitFiles,
  COMMIT_MAX_COMBINED_BYTES,
  COMMIT_MAX_FILES,
  commitFilePathSchema,
  commitFilesSchema,
  fullShaSchema,
  notOverwritable,
} from "../../../shared/commit-files.ts";
import {
  type ConsentServer,
  createPrepareToolRegistrar,
  createWriteToolRegistrar,
  type WriteToolConfig,
} from "../../../shared/consent-kit.ts";
import { type GithubFileRead, readGithubFilesAt } from "../../../shared/github-files.ts";
import {
  commitRefCandidates,
  ghFetch,
  ghQueryPath,
  ghRepoPath,
  isSafeGhSlug,
  isSafeGitRef,
  resolveCommitSha,
  setGhPaging,
} from "../../../shared/github-rest.ts";
import {
  createRegisterSimpleTool,
  createZodToolRegistrar,
  mcpJsonResult as jsonResult,
  mcpJsonResultIfOk,
  requireProcessEnv,
  type ZodObjectSchema,
} from "../../../shared/mcp-tool-kit.ts";
import {
  makeRestToolRegistrar,
  makeRestWriteToolRegistrar,
} from "../../../shared/rest-tool-kit.ts";
import {
  ISSUE_SEARCH_DEFAULT_PER_PAGE,
  ISSUE_SEARCH_MAX_PER_PAGE,
  ISSUE_SEARCH_TEXT_MAX,
  issueSearchFields,
  issueSearchPath,
  projectIssueSearch,
} from "./issue-search.ts";

/** Tool names exposed by this connector — for contract/introspection tests. */
export const GITHUB_TOOL_NAMES = [
  "github_repo_list",
  "github_repo_get",
  "github_pr_list",
  "github_pr_get",
  "github_pr_merge",
  "github_pr_close",
  "github_issue_list",
  "github_issue_search",
  "github_issue_get",
  "github_issue_create",
  "github_issue_comment_create",
  "github_issue_labels_add",
  "github_issue_assignees_add",
  "github_issue_state_set",
  "github_issue_labels_remove",
  "github_issue_assignees_remove",
  "github_issue_update",
  "github_pr_review_create",
  "github_ci_runs",
  "github_ci_run_get",
  "github_branch_delete",
  "github_ref_get",
  "github_commit_get",
  "github_branch_create",
  "github_pr_create",
  "github_pr_update",
  "github_tag_create",
  "github_commit_push",
  "github_files_get",
  "github_commit_prepare",
  "github_file_commit",
] as const;

/** The commit a branch points at now. A bare name is NOT tried as a tag: the commit lands on a branch. */
async function branchHead(
  token: string,
  p: { owner: string; repo: string; branch: string },
): Promise<string> {
  return (await resolveCommitSha(token, p.owner, p.repo, `heads/${p.branch}`)).sha;
}

/** What a read tool reports for one file; `content` only for text. */
function fileView(f: GithubFileRead): Record<string, unknown> {
  if (!f.exists) return { path: f.path, exists: false };
  const base = { path: f.path, exists: true, mode: f.mode, sha: f.sha, size: f.size };
  if (f.kind === "text") return { ...base, content: f.content };
  return { ...base, withheld: f.kind };
}

export function registerGithubTools(
  server: ConsentServer & { tool: (...args: never) => unknown },
): void {
  const registerSimpleTool = createRegisterSimpleTool(server);
  const reg = createZodToolRegistrar(registerSimpleTool);

  /**
   * Every MUTATING GitHub tool goes through here. Outside the gateway this adds the consent gate,
   * the write-scope allow-list, the mutation budget and the audit record; inside the gateway it is a
   * pass-through, because executor.ts (I2) is the gate there.
   */
  const registerWriteTool = createWriteToolRegistrar(server, {
    connector: "github",
    scopeEnv: "NIMBUS_MCP_GITHUB_WRITE_SCOPE",
    scopeKinds: ["repo"],
  });

  /**
   * Prepare tools (shared/prepare-tool-ids.ts) read the state a write is bound to, for the gateway to
   * call BEFORE the write's approval prompt; they are neither reads nor writes to the kit.
   */
  const registerPrepareTool = createPrepareToolRegistrar(server, {
    connector: "github",
    scopeEnv: "NIMBUS_MCP_GITHUB_WRITE_SCOPE",
    scopeKinds: ["repo"],
  });

  /** Standard GitHub tool, read or write: token → ghFetch(buildPath[, buildInit]) → mcpJsonResultIfOk("GitHub"). */
  const githubRest = { tokenEnv: "GITHUB_PAT", serviceLabel: "GitHub", fetch: ghFetch } as const;
  const registerGithubTool = makeRestToolRegistrar({ registrar: reg, ...githubRest });
  const registerRestWriteTool = makeRestWriteToolRegistrar({ registerWriteTool, ...githubRest });

  const repoScope = (p: { owner: string; repo: string }): { kind: string; value: string } => ({
    kind: "repo",
    value: `${p.owner}/${p.repo}`,
  });

  /**
   * The write-tool equivalent of `registerGithubTool`, routed through the write registrar.
   * `scopeTargetOf` is supplied here rather than per tool — every GitHub mutation is scoped to one
   * `owner/repo`, and deriving it centrally means a new write tool cannot forget it.
   */
  function registerGithubWriteTool<T extends { owner: string; repo: string }>(
    name: string,
    cfg: Omit<WriteToolConfig<T>, "scopeTargetOf">,
    description: string,
    schema: ZodObjectSchema<T>,
    buildPath: (parsed: T) => string,
    buildInit?: (parsed: T) => RequestInit,
  ): void {
    registerRestWriteTool(
      name,
      { ...cfg, scopeTargetOf: repoScope },
      description,
      schema,
      buildPath,
      buildInit,
    );
  }

  const jsonInit = (method: string, body: unknown): RequestInit => ({
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  const repoSlugArgs = z.object({
    owner: z.string().refine(isSafeGhSlug, "not a valid GitHub owner name"),
    repo: z.string().refine(isSafeGhSlug, "not a valid GitHub repository name"),
  });

  const githubRepoListSchema = z.object({
    perPage: z.number().int().min(1).max(100).optional(),
    page: z.number().int().min(1).optional(),
  });

  registerGithubTool(
    "github_repo_list",
    "List repositories for the authenticated user (affiliation: owner, collaborator, organization_member).",
    githubRepoListSchema,
    (parsed) =>
      ghQueryPath("/user/repos", (q) => {
        setGhPaging(q, parsed);
        q.set("sort", "updated");
        q.set("affiliation", "owner,collaborator,organization_member");
      }),
  );

  registerGithubTool(
    "github_repo_get",
    "Get repository metadata (owner/repo).",
    repoSlugArgs,
    (parsed) => ghRepoPath(parsed.owner, parsed.repo),
  );

  /** Pulls and issues take one list query: a state filter, paging, newest activity first. */
  const githubStateListSchema = repoSlugArgs.extend({
    state: z.enum(["open", "closed", "all"]).optional(),
    perPage: z.number().int().min(1).max(100).optional(),
    page: z.number().int().min(1).optional(),
  });
  const stateListPath =
    (collection: "pulls" | "issues") =>
    (parsed: z.infer<typeof githubStateListSchema>): string =>
      ghQueryPath(`${ghRepoPath(parsed.owner, parsed.repo)}/${collection}`, (q) => {
        q.set("state", parsed.state ?? "open");
        setGhPaging(q, parsed);
        q.set("sort", "updated");
        q.set("direction", "desc");
      });

  registerGithubTool(
    "github_pr_list",
    "List pull requests for a repository.",
    githubStateListSchema,
    stateListPath("pulls"),
  );

  const githubPrNumberSchema = repoSlugArgs.extend({
    pullNumber: z.number().int().min(1),
  });

  registerGithubTool(
    "github_pr_get",
    "Get a single pull request by number.",
    githubPrNumberSchema,
    (parsed) => `${ghRepoPath(parsed.owner, parsed.repo)}/pulls/${String(parsed.pullNumber)}`,
  );

  const githubPrMergeSchema = repoSlugArgs.extend({
    pullNumber: z.number().int().min(1),
    mergeMethod: z.enum(["merge", "squash", "rebase"]).optional(),
    commitTitle: z.string().max(500).optional(),
    // Lowercase hex only: the sha is sent as given and compared by GitHub, and the preview shows it.
    sha: z
      .string()
      .regex(/^[0-9a-f]{40}$/, "a full 40-character lowercase hex commit sha")
      .optional(),
  });

  registerWriteTool(
    "github_pr_merge",
    { mutates: "github.pr.merge", recoverable: true, scopeTargetOf: repoScope },
    "Merge a pull request. If sha (40 lowercase hex) is given it is sent as the API's sha parameter, the head SHA the pull request must match, and GitHub refuses the merge with a 409 when the head has moved (https://docs.github.com/en/rest/pulls/pulls#merge-a-pull-request).",
    githubPrMergeSchema,
    async (parsed) => {
      const token = requireProcessEnv("GITHUB_PAT");
      const body: Record<string, string> = {};
      if (parsed.mergeMethod !== undefined) {
        body["merge_method"] = parsed.mergeMethod;
      }
      if (parsed.commitTitle !== undefined && parsed.commitTitle !== "") {
        body["commit_title"] = parsed.commitTitle;
      }
      if (parsed.sha !== undefined) {
        body["sha"] = parsed.sha;
      }
      const res = await ghFetch(
        token,
        `${ghRepoPath(parsed.owner, parsed.repo)}/pulls/${String(parsed.pullNumber)}/merge`,
        jsonInit("PUT", body),
      );
      // The merge endpoint documents 409 as "Conflict if sha was provided and pull request head did
      // not match". Without a sha a 409 is not that, so it keeps the generic error.
      if (res.status === 409 && parsed.sha !== undefined) {
        throw new Error(
          `GitHub 409: the pull request head is no longer the approved ${parsed.sha}; nothing was merged. GitHub said: ${res.text.slice(0, 200)}`,
        );
      }
      return mcpJsonResultIfOk("GitHub", res);
    },
  );

  registerGithubWriteTool(
    "github_pr_close",
    { mutates: "github.pr.close", recoverable: true },
    "Close a pull request without merging.",
    githubPrNumberSchema,
    (parsed) => `${ghRepoPath(parsed.owner, parsed.repo)}/pulls/${String(parsed.pullNumber)}`,
    () => jsonInit("PATCH", { state: "closed" }),
  );

  registerGithubTool(
    "github_issue_list",
    "List issues for a repository.",
    githubStateListSchema,
    stateListPath("issues"),
  );

  reg(
    "github_issue_search",
    `Search one repository's issues (never pull requests) for a text, most recently updated first: {total_count, incomplete_results, items:[{number, title, state, html_url, created_at, updated_at, comments, labels:[name]}]}, no issue bodies. text is 1 to ${String(ISSUE_SEARCH_TEXT_MAX)} characters and is always searched as one quoted phrase, so a search qualifier inside it is literal text; a double quote, backslash, control or format character is refused. state is open (default), closed or all; perPage 1 to ${String(ISSUE_SEARCH_MAX_PER_PAGE)} (default ${String(ISSUE_SEARCH_DEFAULT_PER_PAGE)}). Uses GitHub's Search API, whose rate limit is lower and separate.`,
    repoSlugArgs.extend(issueSearchFields),
    async (parsed) => {
      const token = requireProcessEnv("GITHUB_PAT");
      const res = await ghFetch(token, issueSearchPath(parsed));
      if (!res.ok) return mcpJsonResultIfOk("GitHub", res);
      return jsonResult(projectIssueSearch(res.json));
    },
  );

  const githubIssueGetSchema = repoSlugArgs.extend({
    issueNumber: z.number().int().min(1),
  });

  registerGithubTool(
    "github_issue_get",
    "Get a single issue by number.",
    githubIssueGetSchema,
    (parsed) => `${ghRepoPath(parsed.owner, parsed.repo)}/issues/${String(parsed.issueNumber)}`,
  );

  const githubIssueCreateSchema = repoSlugArgs.extend({
    title: z.string().min(1).max(500),
    body: z.string().max(65_000).optional(),
  });

  registerGithubWriteTool(
    "github_issue_create",
    { mutates: "github.issue.create", recoverable: true },
    "Create a new issue in a repository.",
    githubIssueCreateSchema,
    (parsed) => `${ghRepoPath(parsed.owner, parsed.repo)}/issues`,
    (parsed) => jsonInit("POST", { title: parsed.title, body: parsed.body }),
  );

  const githubIssueNumberSchema = repoSlugArgs.extend({
    issueNumber: z.number().int().min(1),
  });
  const issuePath = (parsed: z.infer<typeof githubIssueNumberSchema>): string =>
    `${ghRepoPath(parsed.owner, parsed.repo)}/issues/${String(parsed.issueNumber)}`;

  registerGithubWriteTool(
    "github_issue_comment_create",
    { mutates: "github.issue.comment.create", recoverable: true },
    "Add a comment to an issue or a pull request's conversation (pull requests are issues to GitHub); it posts as the authenticated user and changes nothing else.",
    githubIssueNumberSchema.extend({ body: z.string().min(1).max(65_000) }),
    (parsed) => `${issuePath(parsed)}/comments`,
    (parsed) => jsonInit("POST", { body: parsed.body }),
  );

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

  const reviewPrPath = (p: { owner: string; repo: string; pullNumber: number }): string =>
    `${ghRepoPath(p.owner, p.repo)}/pulls/${String(p.pullNumber)}`;

  /** One inline comment of a review, on the diff's lines. `startLine` makes it a multi-line range. */
  const reviewCommentSchema = z.object({
    path: commitFilePathSchema,
    line: z.number().int().min(1),
    side: z.enum(["LEFT", "RIGHT"]).optional(),
    startLine: z.number().int().min(1).optional(),
    body: z.string().min(1).max(65_000),
  });

  const githubPrReviewCreateSchema = githubPrNumberSchema.extend({
    // GitHub requires a body for both COMMENT and REQUEST_CHANGES.
    body: z.string().min(1).max(65_000),
    // APPROVE is not in the enum: an approval can satisfy branch protection.
    event: z.enum(["COMMENT", "REQUEST_CHANGES"], {
      error:
        "event is COMMENT or REQUEST_CHANGES: an APPROVE review is never sent, because an approval can satisfy branch protection",
    }),
    comments: z.array(reviewCommentSchema).max(50).optional(),
    // Pins the review to the head the owner approved; GitHub's `commit_id`.
    commitId: z
      .string()
      .regex(/^[0-9a-f]{40}$/i, "commitId is a full 40-character hex commit sha")
      .optional(),
  });

  /** A range whose start is not above its end is certain to be refused: shared by refuseBefore and the handler. */
  const reviewProblem = (p: {
    comments?: readonly { line: number; startLine?: number | undefined }[] | undefined;
  }): string | undefined => {
    const i = (p.comments ?? []).findIndex(
      (c) => c.startLine !== undefined && c.startLine >= c.line,
    );
    return i === -1 ? undefined : `comments[${String(i)}]: startLine must be lower than line`;
  };

  registerGithubWriteTool(
    "github_pr_review_create",
    {
      mutates: "github.pr.review.create",
      // A submitted review cannot be deleted through the API (only a pending one can), and a
      // COMMENT review cannot be dismissed, so the pull request's head and state are recorded first.
      recoverable: false,
      capturePreState: async (parsed) => {
        const token = requireProcessEnv("GITHUB_PAT");
        const res = await ghFetch(token, reviewPrPath(parsed));
        const pr = res.json as { state?: unknown; head?: { sha?: unknown } } | null;
        if (!res.ok || pr === null) return { resolved: false, status: res.status };
        return { state: pr.state, headSha: pr.head?.sha };
      },
      refuseBefore: reviewProblem,
    },
    "Submit a review on a pull request: a body, an event, and optional inline comments on the diff (path, line, optional side LEFT or RIGHT, and startLine for a multi-line range). event is COMMENT or REQUEST_CHANGES; REQUEST_CHANGES blocks merging under a branch protection that requires reviews until it is dismissed. It never approves: APPROVE is refused. commitId (a full 40-hex sha, sent as commit_id) pins the review to that commit; without it the review lands on the pull request's current head commit. A submitted review cannot be deleted.",
    githubPrReviewCreateSchema,
    (parsed) => `${reviewPrPath(parsed)}/reviews`,
    (parsed) => {
      const problem = reviewProblem(parsed);
      if (problem !== undefined) throw new Error(problem);
      return jsonInit("POST", {
        body: parsed.body,
        event: parsed.event,
        ...(parsed.commitId === undefined ? {} : { commit_id: parsed.commitId }),
        ...(parsed.comments === undefined
          ? {}
          : {
              comments: parsed.comments.map((c) => ({
                path: c.path,
                line: c.line,
                ...(c.side === undefined ? {} : { side: c.side }),
                ...(c.startLine === undefined ? {} : { start_line: c.startLine }),
                body: c.body,
              })),
            }),
      });
    },
  );

  const githubCiRunsSchema = repoSlugArgs.extend({
    perPage: z.number().int().min(1).max(100).optional(),
    page: z.number().int().min(1).optional(),
  });

  registerGithubTool(
    "github_ci_runs",
    "List GitHub Actions workflow runs for a repository.",
    githubCiRunsSchema,
    (parsed) =>
      ghQueryPath(`${ghRepoPath(parsed.owner, parsed.repo)}/actions/runs`, (q) => {
        setGhPaging(q, parsed);
      }),
  );

  const githubCiRunGetSchema = repoSlugArgs.extend({
    runId: z.number().int().min(1),
  });

  registerGithubTool(
    "github_ci_run_get",
    "Get a single workflow run including jobs URL reference.",
    githubCiRunGetSchema,
    (parsed) => `${ghRepoPath(parsed.owner, parsed.repo)}/actions/runs/${String(parsed.runId)}`,
  );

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

  /** A ref the model names reaches a URL path, so every one passes `isSafeGitRef` at the schema. */
  const gitRefSchema = z.string().min(1).max(255).refine(isSafeGitRef, "not a safe git ref name");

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

  const githubPrCreateSchema = repoSlugArgs.extend({
    head: z.string().min(1).max(255),
    base: z.string().min(1).max(255),
    title: z.string().min(1).max(256),
    body: z.string().max(65_000).optional(),
    draft: z.boolean().optional(),
  });

  registerGithubWriteTool(
    "github_pr_create",
    { mutates: "github.pr.create", recoverable: true },
    "Open a pull request from head (a branch, or user:branch for a fork) into base. Title and body are sent exactly as given.",
    githubPrCreateSchema,
    (parsed) => `${ghRepoPath(parsed.owner, parsed.repo)}/pulls`,
    (parsed) =>
      jsonInit("POST", {
        head: parsed.head,
        base: parsed.base,
        title: parsed.title,
        ...(parsed.body === undefined ? {} : { body: parsed.body }),
        ...(parsed.draft === undefined ? {} : { draft: parsed.draft }),
      }),
  );

  // A plain object, not a `.refine()`d one: the registrar passes `.shape` as the MCP inputSchema and a
  // refined object has none. The at-least-one check is the handler's.
  const githubPrUpdateSchema = githubPrNumberSchema.extend({
    title: z.string().min(1).max(256).optional(),
    body: z.string().max(65_000).optional(),
    base: z.string().min(1).max(255).optional(),
  });
  const prPath = (parsed: { owner: string; repo: string; pullNumber: number }): string =>
    `${ghRepoPath(parsed.owner, parsed.repo)}/pulls/${String(parsed.pullNumber)}`;

  registerGithubWriteTool(
    "github_pr_update",
    {
      mutates: "github.pr.update",
      // An edit overwrites text; its inverse needs the old text, so capture it first.
      recoverable: false,
      capturePreState: async (parsed) => {
        const token = requireProcessEnv("GITHUB_PAT");
        const res = await ghFetch(token, prPath(parsed));
        const pr = res.json as { title?: unknown; body?: unknown; base?: { ref?: unknown } } | null;
        if (!res.ok || pr === null) return { resolved: false, status: res.status };
        return { title: pr.title, body: pr.body, base: pr.base?.ref };
      },
    },
    "Edit a pull request's title, body or base branch (at least one). It never opens, closes or merges it.",
    githubPrUpdateSchema,
    prPath,
    (parsed) => {
      if (parsed.title === undefined && parsed.body === undefined && parsed.base === undefined) {
        throw new Error("github_pr_update needs at least one of title, body, base");
      }
      return jsonInit("PATCH", {
        ...(parsed.title === undefined ? {} : { title: parsed.title }),
        ...(parsed.body === undefined ? {} : { body: parsed.body }),
        ...(parsed.base === undefined ? {} : { base: parsed.base }),
      });
    },
  );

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

  // -------------------------------------------------------------------------------------------
  // Multi-file commit: github_files_get (read), github_commit_prepare (prepare), github_file_commit
  // -------------------------------------------------------------------------------------------

  const READ_LIMIT = COMMIT_MAX_COMBINED_BYTES;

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
