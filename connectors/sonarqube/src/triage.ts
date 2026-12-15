import { z } from "zod";
import type { WriteToolConfig } from "../../../shared/consent-kit.ts";
import { envAuthHeaders, optionalBaseUrl } from "../../../shared/env-json-api.ts";
import { guardedFetch, secureBaseRefusal } from "../../../shared/guarded-fetch.ts";
import { mcpJsonResult as jsonResult, type McpListResult } from "../../../shared/mcp-tool-kit.ts";
import { cappedString } from "../../../shared/pre-state.ts";

const SONAR_DEFAULT_API = "https://sonarcloud.io";
const MAX_COMMENT = 1000;
const MAX_ERROR_MESSAGE = 200;
const MAX_ERROR_BODY_BYTES = 64 * 1024;

const ISSUE_PERMISSION =
  'the token needs "Administer Issues" and must be a user token, because SonarQube Cloud\'s scoped organization tokens are not accepted';
const HOTSPOT_PERMISSION =
  'the token needs "Administer Security Hotspots" and must be a user token, because SonarQube Cloud\'s scoped organization tokens are not accepted';

const sonarHeaders = envAuthHeaders({ env: "SONARQUBE_TOKEN" });

/** The one place the base URL is resolved; the older reads in tools.ts use it too. */
export function sonarBase(): string {
  return optionalBaseUrl("SONARQUBE_URL", SONAR_DEFAULT_API);
}

/** A non-2xx answer from SonarQube. The message never quotes more than the vendor's own `errors[].msg`. */
export class SonarHttpError extends Error {
  readonly status: number;

  constructor(status: number, permission: string | undefined, detail: string | undefined) {
    const head =
      status === 403 && permission !== undefined
        ? `SonarQube 403: ${permission}`
        : `SonarQube ${String(status)}`;
    super(detail === undefined ? head : `${head}: ${detail}`);
    this.name = "SonarHttpError";
    this.status = status;
  }
}

/** The joined `errors[].msg` (at most 200 characters), only when the body is exactly that JSON. */
function errorDetail(text: string): string | undefined {
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch {
    return undefined;
  }
  const errors = (root as { errors?: unknown } | null)?.errors;
  if (!Array.isArray(errors) || errors.length === 0) return undefined;
  const msgs: string[] = [];
  for (const e of errors) {
    const msg = (e as { msg?: unknown } | null)?.msg;
    if (typeof msg !== "string") return undefined;
    msgs.push(msg);
  }
  const joined = msgs.join("; ");
  return joined === "" ? undefined : joined.slice(0, MAX_ERROR_MESSAGE);
}

/** At most 64 KB of the body as text; the rest is cancelled unread. */
async function readCapped(res: Response): Promise<string> {
  if (res.body === null) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (size < MAX_ERROR_BODY_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.byteLength;
    }
  } catch {
    return "";
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  const all = new Uint8Array(Math.min(size, MAX_ERROR_BODY_BYTES));
  let at = 0;
  for (const c of chunks) {
    const part = c.subarray(0, all.length - at);
    all.set(part, at);
    at += part.length;
  }
  return new TextDecoder().decode(all);
}

async function send(
  path: string,
  init: RequestInit,
  permission: string | undefined,
): Promise<string> {
  const res = await guardedFetch(
    "SonarQube",
    `${sonarBase()}${path}`,
    { ...init, headers: { ...sonarHeaders(), ...(init.headers as Record<string, string>) } },
    { requireSecureBase: true },
  );
  if (!res.ok) {
    throw new SonarHttpError(res.status, permission, errorDetail(await readCapped(res)));
  }
  return res.text();
}

/**
 * `POST <path>` with a form-encoded body, through guardedFetch: https (or loopback http) only and a
 * redirect refused. Returns the 2xx body text, which may be empty.
 */
export function sonarPost(
  path: string,
  fields: Readonly<Record<string, string>>,
  permission: string,
): Promise<string> {
  return send(
    path,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(fields).toString(),
    },
    permission,
  );
}

/** The hosts of SonarQube Cloud's three regions (EU, US, AU); none of them accepts ACKNOWLEDGED. */
const CLOUD_HOSTS: ReadonlySet<string> = new Set(["sonarcloud.io", "sonarqube.us", "sonarqube.au"]);

/** The configured base parsed, or the refusal naming the variable (never the value). */
function parsedBase(): { url: URL } | { refusal: string } {
  try {
    return { url: new URL(sonarBase()) };
  } catch {
    return { refusal: "SONARQUBE_URL is not a valid URL" };
  }
}

/** A refusal when the base is unusable: not a URL, or neither https nor loopback http (guardedFetch refuses it again at send time). */
function insecureBaseRefusal(): string | undefined {
  const base = parsedBase();
  return "refusal" in base ? base.refusal : secureBaseRefusal("SonarQube", base.url);
}

function malformed(): Error {
  return new Error("SonarQube: malformed response");
}

function parseObject(text: string): Record<string, unknown> {
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch {
    throw malformed();
  }
  if (root === null || typeof root !== "object" || Array.isArray(root)) throw malformed();
  return root as Record<string, unknown>;
}

function objectOf(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** The six issue fields the tools return; `author` and `assignee` are never carried over. */
function shapeIssue(raw: unknown): Record<string, unknown> {
  const i = objectOf(raw);
  if (i === undefined || typeof i["key"] !== "string") throw malformed();
  return {
    key: i["key"],
    issueStatus: i["issueStatus"],
    status: i["status"],
    resolution: i["resolution"],
    rule: i["rule"],
    project: i["project"],
  };
}

/** `api/issues/search?issues=<key>`, the one issue as the API returns it. */
export async function sonarIssue(
  key: string,
  permission?: string,
): Promise<Record<string, unknown>> {
  const search = new URLSearchParams({ issues: key, ps: "1" });
  const root = parseObject(
    await send(`/api/issues/search?${search.toString()}`, { method: "GET" }, permission),
  );
  const issues = root["issues"];
  if (!Array.isArray(issues)) throw malformed();
  if (issues.length === 0) throw new Error(`SonarQube: issue ${key} not found`);
  const issue = shapeIssue(issues[0]);
  if (issue["key"] !== key) throw new Error(`SonarQube: issue ${key} not found`);
  return issue;
}

export interface Hotspot {
  readonly key: string;
  readonly status: string;
  readonly resolution: string | null;
  readonly rule: {
    readonly key: string;
    readonly name: string | null;
    readonly securityCategory: string | null;
    readonly vulnerabilityProbability: string | null;
  };
  readonly projectKey: string;
  readonly path: string | null;
  readonly line: number | null;
  readonly message: string | null;
  readonly creationDate: string | null;
  readonly updateDate: string | null;
}

/** `api/hotspots/show?hotspot=<key>`, reduced to the fields in {@link Hotspot}; the rest is dropped. */
export async function sonarShowHotspot(key: string, permission?: string): Promise<Hotspot> {
  const search = new URLSearchParams({ hotspot: key });
  const root = parseObject(
    await send(`/api/hotspots/show?${search.toString()}`, { method: "GET" }, permission),
  );
  const rule = objectOf(root["rule"]);
  const projectKey = objectOf(root["project"])?.["key"];
  if (
    typeof root["key"] !== "string" ||
    typeof root["status"] !== "string" ||
    rule === undefined ||
    typeof rule["key"] !== "string" ||
    typeof projectKey !== "string"
  ) {
    throw malformed();
  }
  return {
    key: root["key"],
    status: root["status"],
    resolution: stringOrNull(root["resolution"]),
    rule: {
      key: rule["key"],
      name: stringOrNull(rule["name"]),
      securityCategory: stringOrNull(rule["securityCategory"]),
      vulnerabilityProbability: stringOrNull(rule["vulnerabilityProbability"]),
    },
    projectKey,
    path: stringOrNull(objectOf(root["component"])?.["path"]),
    line: typeof root["line"] === "number" ? root["line"] : null,
    message: stringOrNull(root["message"]),
    creationDate: stringOrNull(root["creationDate"]),
    updateDate: stringOrNull(root["updateDate"]),
  };
}

export const hotspotGetArgs = z.object({ hotspotKey: z.string().min(1) });

export async function handleHotspotGet(p: z.infer<typeof hotspotGetArgs>): Promise<McpListResult> {
  return jsonResult(await sonarShowHotspot(p.hotspotKey));
}

export const HOTSPOT_GET_DESCRIPTION =
  "Fetch one SonarQube security hotspot by key (`api/hotspots/show`). Returns { key, status, resolution, rule { key, name, securityCategory, vulnerabilityProbability }, projectKey, path, line, message, creationDate, updateDate }; changelog, comments, assignee and author are dropped. The hotspot API is deprecated on SonarQube Cloud (since 16 June 2026) but still works there and on SonarQube Server.";

// ---------------------------------------------------------------------------------------------
// sonarqube_issue_transition

const TRANSITIONS = ["accept", "falsepositive", "reopen"] as const;

export const issueTransitionArgs = z.object({
  issueKey: z.string().min(1),
  transition: z.enum(TRANSITIONS),
  comment: z.string().min(1).max(MAX_COMMENT).optional(),
});

type IssueTransitionArgs = z.infer<typeof issueTransitionArgs>;

export const ISSUE_TRANSITION_DESCRIPTION =
  'Transition one SonarQube issue (`POST api/issues/do_transition`): accept, falsepositive or reopen, with an optional comment of 1 to 1000 characters. `reopen` undoes accept and falsepositive, but leaves the issue OPEN, which may differ from the state before (CONFIRMED, for example): the exact prior issueStatus, status and resolution are recorded in the audit pre-state. Works on SonarQube Cloud and SonarQube Server. Needs the "Administer Issues" permission and a user token; SonarQube Cloud\'s scoped organization tokens are not accepted.';

export const issueTransitionConfig: WriteToolConfig<IssueTransitionArgs> = {
  mutates: "sonarqube.issue.transition",
  recoverable: true,
  refuseBefore: insecureBaseRefusal,
  capturePreState: async (p) => {
    const i = await sonarIssue(p.issueKey, ISSUE_PERMISSION);
    return {
      issueStatus: cappedString(i["issueStatus"]),
      status: cappedString(i["status"]),
      resolution: cappedString(i["resolution"]),
    };
  },
  scopeTargetOf: (p) => ({ kind: "issue", value: p.issueKey }),
};

export async function handleIssueTransition(p: IssueTransitionArgs): Promise<McpListResult> {
  const refusal = insecureBaseRefusal();
  if (refusal !== undefined) throw new Error(`${refusal}; nothing was sent`);
  const text = await sonarPost(
    "/api/issues/do_transition",
    {
      issue: p.issueKey,
      transition: p.transition,
      ...(p.comment === undefined ? {} : { comment: p.comment }),
    },
    ISSUE_PERMISSION,
  );
  try {
    return jsonResult({ ok: true, issue: shapeIssue(parseObject(text)["issue"]) });
  } catch {
    throw new Error("SonarQube: malformed response (the change may have been applied)");
  }
}

// ---------------------------------------------------------------------------------------------
// sonarqube_hotspot_review

export const hotspotReviewArgs = z.object({
  hotspotKey: z.string().min(1),
  status: z.enum(["TO_REVIEW", "REVIEWED"]),
  resolution: z.enum(["FIXED", "SAFE", "ACKNOWLEDGED"]).optional(),
  comment: z.string().min(1).max(MAX_COMMENT).optional(),
});

type HotspotReviewArgs = z.infer<typeof hotspotReviewArgs>;

/** A refusal for a combination SonarQube rejects, or `undefined`. Used before the prompt and in the handler. */
function hotspotRefusal(p: Pick<HotspotReviewArgs, "status" | "resolution">): string | undefined {
  const base = parsedBase();
  if ("refusal" in base) return base.refusal;
  const insecure = secureBaseRefusal("SonarQube", base.url);
  if (insecure !== undefined) return insecure;
  if (p.status === "TO_REVIEW" && p.resolution !== undefined) {
    return "resolution is only allowed with status REVIEWED";
  }
  if (p.status === "REVIEWED" && p.resolution === undefined) {
    return "resolution is required with status REVIEWED";
  }
  if (p.resolution === "ACKNOWLEDGED" && CLOUD_HOSTS.has(base.url.hostname)) {
    return "resolution ACKNOWLEDGED is not available on SonarQube Cloud (sonarcloud.io, sonarqube.us, sonarqube.au)";
  }
  return undefined;
}

export const HOTSPOT_REVIEW_DESCRIPTION =
  'Review one SonarQube security hotspot (`POST api/hotspots/change_status`): status REVIEWED needs a resolution (FIXED or SAFE; ACKNOWLEDGED only on SonarQube Server 10.1 and later, never on SonarQube Cloud), status TO_REVIEW takes none. Optional comment of 1 to 1000 characters. Setting TO_REVIEW undoes a review; the exact prior status and resolution are recorded in the audit pre-state. Returns the hotspot read back afterwards. The hotspot API is deprecated on SonarQube Cloud. Needs the "Administer Security Hotspots" permission and a user token; SonarQube Cloud\'s scoped organization tokens are not accepted.';

export const hotspotReviewConfig: WriteToolConfig<HotspotReviewArgs> = {
  mutates: "sonarqube.hotspot.change_status",
  recoverable: true,
  refuseBefore: hotspotRefusal,
  capturePreState: async (p) => {
    const h = await sonarShowHotspot(p.hotspotKey, HOTSPOT_PERMISSION);
    return { status: cappedString(h.status), resolution: cappedString(h.resolution) };
  },
  scopeTargetOf: (p) => ({ kind: "hotspot", value: p.hotspotKey }),
};

export async function handleHotspotReview(p: HotspotReviewArgs): Promise<McpListResult> {
  const refusal = hotspotRefusal(p);
  if (refusal !== undefined) throw new Error(`${refusal}; nothing was sent`);
  await sonarPost(
    "/api/hotspots/change_status",
    {
      hotspot: p.hotspotKey,
      status: p.status,
      ...(p.resolution === undefined ? {} : { resolution: p.resolution }),
      ...(p.comment === undefined ? {} : { comment: p.comment }),
    },
    HOTSPOT_PERMISSION,
  );
  try {
    return jsonResult({ ok: true, hotspot: await sonarShowHotspot(p.hotspotKey) });
  } catch {
    return jsonResult({ ok: true, readBack: "failed" });
  }
}
