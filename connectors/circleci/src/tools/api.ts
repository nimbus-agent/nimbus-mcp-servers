/** CircleCI API requests, and what a job reply is reduced to. */

import { guardedFetch } from "../../../../shared/guarded-fetch.ts";
import { type RestFetchResult, toRestFetchResult } from "../../../../shared/rest-tool-kit.ts";

export const CCI_API = "https://circleci.com/api/v2";

export function projectPathSegments(projectSlug: string): string {
  return projectSlug
    .split("/")
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
    .map((s) => encodeURIComponent(s))
    .join("/");
}

export async function circleciFetch(
  token: string,
  path: string,
  init?: RequestInit,
): Promise<RestFetchResult> {
  const url = path.startsWith("http") ? path : `${CCI_API}${path}`;
  // guardedFetch: the Circle-Token header must never follow a redirect to another origin, and a
  // redirect on a write is refused rather than replayed.
  const res = await guardedFetch("CircleCI", url, {
    ...init,
    headers: {
      Accept: "application/json",
      "Circle-Token": token,
      ...(init?.headers as Record<string, string> | undefined),
    },
  });
  return toRestFetchResult(res);
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v !== "" ? v : undefined;
}

function num(v: unknown): number | undefined {
  return typeof v === "number" ? v : undefined;
}

/**
 * The job fields a cancel preview needs, read defensively: `GET /project/{slug}/job/{n}` is not on
 * the CircleCI v2 reference page (only `GET /jobs/{job_id}`, whose fields are `name, job_number,
 * status, pipeline_id, started_at, stopped_at`), so each field is taken under both spellings when
 * one is plausible and an absent one is left out. Live check item.
 */
export function projectJob(raw: unknown): Record<string, unknown> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("CircleCI returned no job");
  }
  const r = raw as Record<string, unknown>;
  const pipeline =
    typeof r["pipeline"] === "object" && r["pipeline"] !== null
      ? (r["pipeline"] as Record<string, unknown>)
      : {};
  const out: Record<string, unknown> = {};
  const set = (k: string, v: unknown): void => {
    if (v !== undefined) out[k] = v;
  };
  set("name", str(r["name"]));
  set("number", num(r["number"]) ?? num(r["job_number"]));
  set("status", str(r["status"]));
  set("startedAt", str(r["started_at"]));
  set("stoppedAt", str(r["stopped_at"]));
  set("webUrl", str(r["web_url"]));
  set("pipelineId", str(r["pipeline_id"]) ?? str(pipeline["id"]));
  if (Object.keys(out).length === 0) throw new Error("CircleCI returned no job");
  return out;
}
