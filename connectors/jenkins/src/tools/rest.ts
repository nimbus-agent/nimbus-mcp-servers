/** Jenkins JSON reads and job actions. */

import { refuseHtmlPageRead } from "../../../../shared/json-read.ts";
import {
  getJenkinsCrumb,
  jenkinsAuthHeader,
  jenkinsBaseUrl,
  jenkinsFetchJson,
  jenkinsPost,
  jobApiRoot,
} from "../jenkins-api.ts";

/**
 * GET one Jenkins JSON endpoint, throwing `Jenkins <status>: <body>` on a
 * non-2xx. Module scope, not nested in the registrar: it closes over nothing.
 */
export async function jenkinsGetJsonExpectOk(url: string): Promise<unknown> {
  const res = await jenkinsFetchJson(url, { method: "GET", authHeader: jenkinsAuthHeader() });
  if (!res.ok) {
    throw new Error(`Jenkins ${String(res.status)}: ${res.text.slice(0, 400)}`);
  }
  refuseHtmlPageRead("Jenkins", res);
  return res.json;
}

/**
 * A state-changing POST to `<job root><suffix>`, carrying the CSRF crumb Jenkins requires for
 * one. A failure throws `Jenkins <action> <status>: <body>`. Module scope for the same reason as
 * {@link jenkinsGetJsonExpectOk}: it closes over nothing.
 */
export async function postToJob(jobName: string, suffix: string, action: string): Promise<void> {
  const base = jenkinsBaseUrl();
  const auth = jenkinsAuthHeader();
  const crumb = await getJenkinsCrumb(base, auth);
  const url = `${jobApiRoot(base, jobName)}${suffix}`;
  const res = await jenkinsPost(url, auth, crumb);
  if (!res.ok) {
    throw new Error(`Jenkins ${action} ${String(res.status)}: ${res.text.slice(0, 400)}`);
  }
}
