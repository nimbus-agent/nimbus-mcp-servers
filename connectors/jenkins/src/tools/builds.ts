/** Build tools: list, read, trigger, abort and log. */

import { z } from "zod";
import { htmlInsteadOfJson } from "../../../../shared/json-read.ts";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import {
  jenkinsAuthHeader,
  jenkinsBaseUrl,
  jenkinsGuardedFetch,
  jobApiRoot,
} from "../jenkins-api.ts";
import { jobNameSchema } from "./args.ts";
import type { JenkinsRegistrars } from "./registrars.ts";
import { jenkinsGetJsonExpectOk, postToJob } from "./rest.ts";

export function registerBuildTools(kit: JenkinsRegistrars): void {
  const { reg, registerWriteTool } = kit;

  reg(
    "jenkins_build_list",
    "List recent builds for a job.",
    z.object({
      jobName: z.string().min(1),
      limit: z.number().int().min(1).max(50).optional(),
    }),
    async (parsed) => {
      const base = jenkinsBaseUrl();
      const lim = parsed.limit ?? 20;
      const tree = encodeURIComponent(
        `builds[number,url,result,duration,timestamp,building]{0,${String(lim)}}`,
      );
      const url = `${jobApiRoot(base, parsed.jobName)}/api/json?tree=${tree}`;
      return jsonResult(await jenkinsGetJsonExpectOk(url));
    },
  );

  reg(
    "jenkins_build_get",
    "Get a single build by job name and build number.",
    z.object({
      jobName: z.string().min(1),
      buildNumber: z.number().int().min(1),
    }),
    async (parsed) => {
      const base = jenkinsBaseUrl();
      const url = `${jobApiRoot(base, parsed.jobName)}/${String(parsed.buildNumber)}/api/json`;
      return jsonResult(await jenkinsGetJsonExpectOk(url));
    },
  );

  registerWriteTool(
    "jenkins_build_trigger",
    {
      mutates: "jenkins.build.trigger",
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "job", value: p.jobName }),
    },
    "Trigger a new build for a job.",
    jobNameSchema,
    async (parsed) => {
      await postToJob(parsed.jobName, "/build", "trigger");
      return jsonResult({ ok: true, jobName: parsed.jobName });
    },
  );

  registerWriteTool(
    "jenkins_build_abort",
    {
      mutates: "jenkins.build.abort",
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "job", value: p.jobName }),
    },
    "Abort/stop a running build.",
    z.object({
      jobName: z.string().min(1),
      buildNumber: z.number().int().min(1),
    }),
    async (parsed) => {
      await postToJob(parsed.jobName, `/${String(parsed.buildNumber)}/stop`, "abort");
      return jsonResult({ ok: true, jobName: parsed.jobName, buildNumber: parsed.buildNumber });
    },
  );

  reg(
    "jenkins_build_log_tail",
    "Fetch console text for a build (full log; tail client-side).",
    z.object({
      jobName: z.string().min(1),
      buildNumber: z.number().int().min(1),
      maxLines: z.number().int().min(1).max(5000).optional(),
    }),
    async (parsed) => {
      const base = jenkinsBaseUrl();
      const auth = jenkinsAuthHeader();
      const url = `${jobApiRoot(base, parsed.jobName)}/${String(parsed.buildNumber)}/consoleText`;
      const res = await jenkinsGuardedFetch(url, { headers: { Authorization: auth } });
      const text = await res.text();
      if (!res.ok) {
        throw new Error(`Jenkins log ${String(res.status)}: ${text.slice(0, 400)}`);
      }
      // A console log is plain text. An answer typed as HTML is a sign-in or proxy page, which
      // used to come back as the log. The type decides, not the text: a log may print HTML.
      if (/^\s*text\/html\b/i.test(res.headers.get("content-type") ?? "")) {
        throw new Error(htmlInsteadOfJson("Jenkins", "the build log"));
      }
      const maxLines = parsed.maxLines ?? 200;
      const lines = text.split(/\r?\n/);
      const tail = lines.slice(Math.max(0, lines.length - maxLines)).join("\n");
      return jsonResult({
        jobName: parsed.jobName,
        buildNumber: parsed.buildNumber,
        lineCount: lines.length,
        tail,
      });
    },
  );
}
