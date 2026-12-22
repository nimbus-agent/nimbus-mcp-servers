/** Listing workflows and runs, and reading a run, its jobs and its log. */

import { z } from "zod";
import {
  GH_ACCEPT,
  GH_API_VERSION,
  ghApiBase,
  ghQueryPath,
  ghRepoPath,
  setGhPaging,
} from "../../../../shared/github-rest.ts";
import {
  fetchWithTimeout,
  mcpJsonResult as jsonResult,
  requireProcessEnv,
} from "../../../../shared/mcp-tool-kit.ts";
import { repoSlugArgs, runIdSchema } from "./args.ts";
import type { GithubActionsRegistrars } from "./registrars.ts";

export function registerRunReadTools(kit: GithubActionsRegistrars): void {
  const { reg, registerGhaTool } = kit;

  const runListSchema = repoSlugArgs.extend({
    perPage: z.number().int().min(1).max(100).optional(),
    page: z.number().int().min(1).optional(),
    branch: z.string().optional(),
    event: z.string().optional(),
    status: z.string().optional(),
  });

  registerGhaTool(
    "gha_workflow_list",
    "List GitHub Actions workflows for a repository.",
    repoSlugArgs.extend({
      perPage: z.number().int().min(1).max(100).optional(),
      page: z.number().int().min(1).optional(),
    }),
    (parsed) =>
      ghQueryPath(`${ghRepoPath(parsed.owner, parsed.repo)}/actions/workflows`, (q) => {
        setGhPaging(q, parsed);
      }),
  );

  registerGhaTool("gha_run_list", "List workflow runs for a repository.", runListSchema, (parsed) =>
    ghQueryPath(`${ghRepoPath(parsed.owner, parsed.repo)}/actions/runs`, (q) => {
      setGhPaging(q, parsed);
      if (parsed.branch !== undefined) {
        q.set("branch", parsed.branch);
      }
      if (parsed.event !== undefined) {
        q.set("event", parsed.event);
      }
      if (parsed.status !== undefined) {
        q.set("status", parsed.status);
      }
    }),
  );

  registerGhaTool(
    "gha_run_get",
    "Get a single workflow run by id.",
    runIdSchema,
    (parsed) => `${ghRepoPath(parsed.owner, parsed.repo)}/actions/runs/${String(parsed.runId)}`,
  );

  registerGhaTool(
    "gha_run_jobs",
    "List jobs for a workflow run.",
    runIdSchema,
    (parsed) =>
      `${ghRepoPath(parsed.owner, parsed.repo)}/actions/runs/${String(parsed.runId)}/jobs`,
  );

  reg(
    "gha_run_log",
    "Download console log text for a job (truncated).",
    repoSlugArgs.extend({
      jobId: z.number().int().min(1),
      maxChars: z.number().int().min(1000).max(500_000).optional(),
    }),
    async (parsed) => {
      const token = requireProcessEnv("GITHUB_PAT");
      const url = `${ghApiBase()}${ghRepoPath(parsed.owner, parsed.repo)}/actions/jobs/${String(parsed.jobId)}/logs`;
      // The log lives in third-party storage behind a redirect, so the redirect is followed BY HAND:
      // the token goes to the API host only, never to wherever the Location points.
      // Both hops go through fetchWithTimeout so neither can hang the tool call. The redirect
      // policy stays explicit here (not guardedFetch) because the second hop is a different origin
      // by design and must carry no credential at all.
      let res = await fetchWithTimeout(url, {
        headers: {
          Accept: GH_ACCEPT,
          Authorization: `Bearer ${token}`,
          "X-GitHub-Api-Version": GH_API_VERSION,
        },
        redirect: "manual",
      });
      const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
      if (location !== null) {
        const target = new URL(location, url);
        // The Location is the server's to choose: only https (or http when the API base itself
        // is http, e.g. an internal GHES) is followed, never file:, ftp: or the like.
        if (target.protocol !== "https:" && target.protocol !== new URL(url).protocol) {
          throw new Error(`GitHub Actions logs: refusing to follow a ${target.protocol} redirect`);
        }
        res = await fetchWithTimeout(target.href, { redirect: "follow" });
      }
      const text = await res.text();
      if (!res.ok) {
        throw new Error(`GitHub Actions logs ${String(res.status)}: ${text.slice(0, 400)}`);
      }
      const max = parsed.maxChars ?? 64_000;
      const tail = text.length > max ? text.slice(-max) : text;
      return jsonResult({
        jobId: parsed.jobId,
        truncated: text.length > max,
        totalChars: text.length,
        text: tail,
      });
    },
  );
}
