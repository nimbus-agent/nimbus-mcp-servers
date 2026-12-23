import { envAuthHeaders } from "../../../shared/env-json-api.ts";
import { guardedFetch } from "../../../shared/guarded-fetch.ts";
import { asRecord } from "../../../shared/search-filter.ts";
import { oktaOrgOrigin } from "./org-url.ts";

const LABEL = "Okta";
const MAX_SUMMARY = 300;

const oktaHeaders = envAuthHeaders({ env: "OKTA_API_TOKEN", scheme: "SSWS" });

/** What is kept of a user: nothing else of the profile leaves this connector. */
export type OktaUser = {
  readonly id: string;
  readonly login: string | null;
  readonly status: string | null;
  readonly lastLogin: string | null;
};

export type LifecycleChange = "suspend" | "unsuspend";

function parsed(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** Okta's own code and summary for a refused request; the rest of the body is not quoted. */
function refusal(status: number, text: string): string {
  const body = asRecord(parsed(text));
  const parts = [body?.["errorCode"], body?.["errorSummary"]].filter(
    (p): p is string => typeof p === "string",
  );
  const head = `${LABEL} ${String(status)}`;
  return parts.length === 0 ? head : `${head}: ${parts.join(" ").slice(0, MAX_SUMMARY)}`;
}

/** The base is resolved before the headers, so a connector missing both names the URL first. */
function send(method: "GET" | "POST", path: string): Promise<Response> {
  const url = `${oktaOrgOrigin()}${path}`;
  return guardedFetch(LABEL, url, { method, headers: oktaHeaders() });
}

function textOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** One user, by id. A reply about any other user is refused. */
export async function readUser(userId: string): Promise<OktaUser> {
  const res = await send("GET", `/api/v1/users/${encodeURIComponent(userId)}`);
  const text = await res.text();
  if (!res.ok) throw new Error(refusal(res.status, text));
  const user = asRecord(parsed(text));
  if (user?.["id"] !== userId) throw new Error(`${LABEL}: the reply is not about this user`);
  return {
    id: userId,
    login: textOrNull(asRecord(user["profile"])?.["login"]),
    status: textOrNull(user["status"]),
    lastLogin: textOrNull(user["lastLogin"]),
  };
}

/**
 * Sends one lifecycle change. A 4xx means Okta refused it, so nothing changed; after any other
 * failure the request may have been carried out, and the error says so.
 */
export async function changeLifecycle(userId: string, change: LifecycleChange): Promise<void> {
  const path = `/api/v1/users/${encodeURIComponent(userId)}/lifecycle/${change}`;
  // Resolved here too, so a missing setting is not reported as a request that may have run.
  oktaOrgOrigin();
  oktaHeaders();
  let status: number;
  let text: string;
  try {
    const res = await send("POST", path);
    status = res.status;
    text = await res.text();
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    throw new Error(`${why}; the ${change} may have been applied, read the user before retrying`);
  }
  if (status >= 200 && status < 300) return;
  const reason = refusal(status, text);
  if (status >= 400 && status < 500) {
    throw new Error(`${reason}; the ${change} was not applied`);
  }
  throw new Error(`${reason}; the ${change} may have been applied, read the user before retrying`);
}
