/** Requests to Azure DevOps, and what each failure says about a change. */

import { capText } from "../../../shared/cap-text.ts";
import { messageOf, REDACTED } from "../../../shared/error-text.ts";
import { guardedFetch } from "../../../shared/guarded-fetch.ts";
import { type Obj, str } from "../../../shared/json-reply.ts";
import { fetchWithTimeout } from "../../../shared/mcp-tool-kit.ts";
import { asRecord } from "../../../shared/search-filter.ts";
import { jsonOrUndefined } from "../../../shared/send-change.ts";
import type { AzureSettings } from "./settings.ts";

const LABEL = "Azure DevOps";
const HOST = "https://dev.azure.com";
const TIMEOUT_MS = 15_000;
const MAX_REASON = 600;
/** The list of a project's ticket types is the largest answer: about 50 KB a type. */
const MAX_MIB = 16;
const MAX_BYTES = MAX_MIB * 1024 * 1024;
const NOT_SIGNED_IN = `${LABEL} did not accept the token: sign in again`;

const NOT_CHANGED = "; nothing was changed";
export const MAYBE_CHANGED =
  "; the change may have been applied, look at it in Azure DevOps before calling again";

/** A failed request. `unsure` means a change may have been carried out all the same. */
class AzureDevopsError extends Error {
  constructor(
    message: string,
    readonly unsure: boolean,
  ) {
    super(message);
  }
}

export interface AzureChange {
  readonly method: "PATCH" | "POST";
  readonly path: string;
  readonly contentType: "application/json" | "application/json-patch+json";
  readonly body: unknown;
}

const credential = (token: string): string => Buffer.from(`:${token}`).toString("base64");

/** Azure DevOps' text may repeat what was sent: the token, or the Basic value made of it. */
function withoutToken(text: string, token: string): string {
  const sent = credential(token);
  const forms = [sent, sent.replace(/={1,2}$/, ""), token];
  return forms.reduce((left, form) => left.split(form).join(REDACTED), text);
}

/** Where Azure DevOps sends a caller whose token it does not accept. */
function isSignInPage(location: string | null, asked: string): boolean {
  if (location === null || !URL.canParse(location, asked)) return false;
  const { protocol, hostname, pathname } = new URL(location, asked);
  if (protocol !== "https:") return false;
  if (hostname === "login.microsoftonline.com") return true;
  const azure = hostname === "dev.azure.com" || hostname.endsWith(".vssps.visualstudio.com");
  return azure && pathname.toLowerCase() === "/_signin";
}

/**
 * A refused token is not always a 401: a read and a comment are redirected to the sign-in page,
 * and a 203 can carry that page itself, which would otherwise be taken for a success.
 */
function refuseDetour(res: Response, asked: string): void {
  if (res.status >= 300 && res.status < 400) {
    if (isSignInPage(res.headers.get("location"), asked)) {
      throw new AzureDevopsError(NOT_SIGNED_IN, false);
    }
    const status = String(res.status);
    throw new AzureDevopsError(`${LABEL} answered with a redirect (${status}); refused`, true);
  }
  if (res.status !== 203) return;
  if (res.headers.get("content-type")?.includes("text/html") === true) {
    throw new AzureDevopsError(NOT_SIGNED_IN, false);
  }
  throw new AzureDevopsError(`${LABEL} 203: an answer from somewhere in between`, true);
}

/** Handed to guardedFetch: no redirect ever gets past here, so it follows none, on any host. */
async function transport(url: string, init: RequestInit): Promise<Response> {
  let res: Response;
  try {
    // The signal also ends a body that never does; fetchWithTimeout only waits for its start.
    const signal = AbortSignal.timeout(TIMEOUT_MS);
    res = await fetchWithTimeout(url, { ...init, signal }, TIMEOUT_MS);
  } catch (err) {
    throw new AzureDevopsError(`${LABEL}: no answer (${messageOf(err)})`, true);
  }
  refuseDetour(res, url);
  return res;
}

async function boundedText(res: Response): Promise<string> {
  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  for await (const chunk of res.body ?? []) {
    bytes += chunk.byteLength;
    if (bytes > MAX_BYTES) {
      throw new AzureDevopsError(`${LABEL}: the answer is over ${String(MAX_MIB)} MiB`, true);
    }
    text += decoder.decode(chunk, { stream: true });
  }
  return text + decoder.decode();
}

async function textOf(res: Response): Promise<string> {
  try {
    return await boundedText(res);
  } catch (err) {
    if (err instanceof AzureDevopsError) throw err;
    throw new AzureDevopsError(`${LABEL}: the answer was cut off (${messageOf(err)})`, true);
  }
}

function waitText(headers: Headers): string {
  const seconds = Number(headers.get("retry-after") ?? undefined);
  return seconds > 0 ? `; try again in ${String(seconds)} s` : "";
}

function failure(res: Response, text: string, token: string): AzureDevopsError {
  const said = str(asRecord(jsonOrUndefined(text))?.["message"]) ?? text.trim();
  // Before it is cut to length: half a token would no longer be recognised.
  const reason = capText(withoutToken(said, token), MAX_REASON) ?? "no reason given";
  const start = `${LABEL} ${String(res.status)}: `;
  switch (res.status) {
    case 401:
      return new AzureDevopsError(NOT_SIGNED_IN, false);
    case 403:
      return new AzureDevopsError(
        `${start}the token may lack Work Items (Read & write), or a rule forbids it: ${reason}`,
        false,
      );
    case 412:
      return new AzureDevopsError(`${start}the ticket has changed meanwhile; read it again`, false);
    case 429:
      return new AzureDevopsError(`${start}too many requests${waitText(res.headers)}`, false);
    default:
      return new AzureDevopsError(start + reason, res.status >= 500 || res.status === 408);
  }
}

/** The answer's object. Its strings are looked through once more: JSON can write any character as an escape. */
function objectOf(text: string, token: string): Obj | undefined {
  const clean = (_key: string, value: unknown): unknown =>
    typeof value === "string" ? withoutToken(value, token) : value;
  try {
    return asRecord(JSON.parse(text, clean));
  } catch {
    return undefined;
  }
}

async function exchange(settings: AzureSettings, path: string, init: RequestInit): Promise<Obj> {
  const headers = {
    Authorization: `Basic ${credential(settings.token)}`,
    Accept: "application/json",
    ...(init.headers as Record<string, string> | undefined),
  };
  const url = `${HOST}/${settings.org}${path}`;
  const res = await guardedFetch(LABEL, url, { ...init, headers }, { fetch: transport });
  if (!res.ok) {
    // The status alone says what a refusal means for the change, also when its text cannot be read.
    throw failure(res, await textOf(res).catch(() => ""), settings.token);
  }
  const answer = objectOf(await textOf(res), settings.token);
  if (answer === undefined) {
    throw new AzureDevopsError(`${LABEL}: the answer is not a JSON object`, true);
  }
  return answer;
}

/** One GET. `path` starts after the organization, with its query. */
export async function azureRead(settings: AzureSettings, path: string): Promise<Obj> {
  try {
    return await exchange(settings, path, { method: "GET" });
  } catch (err) {
    throw new Error(withoutToken(messageOf(err), settings.token));
  }
}

/** What comes before a change is sent: when it fails, the failure says that nothing was changed. */
export async function beforeSending<T>(prepare: () => Promise<T>): Promise<T> {
  try {
    return await prepare();
  } catch (err) {
    const text = messageOf(err);
    throw new Error(text.endsWith(NOT_CHANGED) ? text : text + NOT_CHANGED);
  }
}

/** One change, sent once whatever happens; a failure says whether it may have been applied. */
export async function azureWrite(settings: AzureSettings, change: AzureChange): Promise<Obj> {
  const { method, path, contentType, body } = change;
  try {
    return await exchange(settings, path, {
      method,
      headers: { "Content-Type": contentType },
      body: JSON.stringify(body),
    });
  } catch (err) {
    const sure = err instanceof AzureDevopsError && !err.unsure;
    const text = withoutToken(messageOf(err), settings.token);
    throw new Error(text + (sure ? NOT_CHANGED : MAYBE_CHANGED));
  }
}
