/** Listing and reading jobs. */

import { z } from "zod";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import { jenkinsBaseUrl, jobApiRoot } from "../jenkins-api.ts";
import { jobNameSchema } from "./args.ts";
import type { JenkinsRegistrars } from "./registrars.ts";
import { jenkinsGetJsonExpectOk } from "./rest.ts";

export function registerJobTools(kit: JenkinsRegistrars): void {
  const { reg } = kit;

  // `fullName`, exactly: Jenkins matches a `tree` name case-sensitively and leaves an unknown
  // one out without an error, so `fullname` returned short names only.
  const JOBS_TREE =
    "jobs[name,fullName,url,jobs[name,fullName,url,jobs[name,fullName,url,jobs[name,fullName,url]]]]";

  type JobNode = {
    name?: string;
    fullName?: string;
    url?: string;
    jobs?: JobNode[];
  };

  function jenkinsJobNodeDisplayName(n: JobNode): string {
    if (typeof n.fullName === "string" && n.fullName !== "") {
      return n.fullName;
    }
    if (typeof n.name === "string") {
      return n.name;
    }
    return "";
  }

  function flattenJobs(
    nodes: JobNode[] | undefined,
    out: { fullName: string; url?: string }[],
  ): void {
    if (nodes === undefined) {
      return;
    }
    for (const n of nodes) {
      const fn = jenkinsJobNodeDisplayName(n);
      if (fn !== "") {
        if (typeof n.url === "string") {
          out.push({ fullName: fn, url: n.url });
        } else {
          out.push({ fullName: fn });
        }
      }
      flattenJobs(n.jobs, out);
    }
  }

  reg(
    "jenkins_job_list",
    "List Jenkins jobs (nested folders, limited depth).",
    z.object({}),
    async () => {
      const base = jenkinsBaseUrl();
      const url = `${base}/api/json?tree=${encodeURIComponent(JOBS_TREE)}`;
      const root = await jenkinsGetJsonExpectOk(url);
      if (root === null || typeof root !== "object" || Array.isArray(root)) {
        throw new Error("Jenkins: invalid jobs response");
      }
      const jobsRaw = (root as Record<string, unknown>)["jobs"];
      const list: { fullName: string; url?: string }[] = [];
      flattenJobs(Array.isArray(jobsRaw) ? (jobsRaw as JobNode[]) : undefined, list);
      return jsonResult({ jobs: list });
    },
  );

  reg(
    "jenkins_job_get",
    "Get Jenkins job metadata by full name.",
    jobNameSchema,
    async (parsed) => {
      const base = jenkinsBaseUrl();
      const root = jobApiRoot(base, parsed.jobName);
      const url = `${root}/api/json`;
      return jsonResult(await jenkinsGetJsonExpectOk(url));
    },
  );
}
