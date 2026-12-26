/** Requests to monday.com's GraphQL API, and what each failure says about a change. */

import { arrayOf } from "../../../shared/capped-list.ts";
import { guardedFetch } from "../../../shared/guarded-fetch.ts";
import { fetchWithTimeout, requireProcessEnv } from "../../../shared/mcp-tool-kit.ts";
import { asRecord } from "../../../shared/search-filter.ts";
import { jsonOrUndefined } from "../../../shared/send-change.ts";

const LABEL = "monday.com";
const ENDPOINT = "https://api.monday.com/v2";
const API_VERSION = "2026-10";
const TIMEOUT_MS = 15_000;
const MAX_ERROR_TEXT = 600;

export type Variables = Readonly<Record<string, unknown>>;
type Data = Record<string, unknown>;

/** No reply at all: the only failure after which a write is sent again. */
class NoReply extends Error {}

/** A reply that is a failure. `unsure` means the change may have been carried out all the same. */
class MondayError extends Error {
  constructor(
    message: string,
    readonly unsure: boolean,
  ) {
    super(message);
  }
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** `redirect: "manual"` comes from guardedFetch, so the token never follows one. */
async function transport(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetchWithTimeout(url, init, TIMEOUT_MS);
  } catch (err) {
    throw new NoReply(`${LABEL}: no reply (${messageOf(err)})`);
  }
}

function post(
  token: string,
  body: string,
  read: boolean,
  idempotencyKey?: string,
): Promise<Response> {
  const headers = {
    Authorization: token,
    "API-Version": API_VERSION,
    "Content-Type": "application/json",
    ...(idempotencyKey === undefined ? {} : { "Idempotency-Key": idempotencyKey }),
  };
  const init = { method: "POST", headers, body };
  return guardedFetch(LABEL, ENDPOINT, init, { fetch: transport, read });
}

function errorLine(error: unknown): string {
  const record = asRecord(error);
  const message = typeof record?.["message"] === "string" ? record["message"] : "unknown error";
  const code = asRecord(record?.["extensions"])?.["code"];
  return typeof code === "string" ? `${message} (${code})` : message;
}

/** The wait monday names: `retry_in_seconds` in the body, else the `Retry-After` header. */
function retrySeconds(body: Data, errors: unknown[], headers: Headers): number | undefined {
  const named = [
    ...errors.map((e) => asRecord(asRecord(e)?.["extensions"])?.["retry_in_seconds"]),
    body["retry_in_seconds"],
    Number(headers.get("retry-after") ?? undefined),
  ];
  return named.find((s): s is number => typeof s === "number" && s > 0);
}

/** monday's own words for a failed reply, with when to try again if it said. */
function failureText(res: Response, body: Data, errors: unknown[]): string {
  const reasons =
    errors.length > 0
      ? errors.map(errorLine).join("; ")
      : String(body["error_message"] ?? "no reason given");
  const seconds = retrySeconds(body, errors, res.headers);
  const daily = reasons.includes("DAILY_LIMIT_EXCEEDED")
    ? "; the account's daily call limit resets at midnight UTC"
    : "";
  const wait = seconds === undefined ? "" : `; try again in ${String(seconds)} s`;
  return `${LABEL} ${String(res.status)}: ${reasons.slice(0, MAX_ERROR_TEXT)}${daily}${wait}`;
}

/** Whether a failed reply leaves open that the change ran: a 5xx, a conflict, or a partial result. */
function isUnsure(status: number, body: Data, errors: unknown[]): boolean {
  const codes = errors.map((e) => asRecord(asRecord(e)?.["extensions"])?.["status_code"]);
  const statuses = [status, ...codes.filter((c): c is number => typeof c === "number")];
  const partial = Object.values(asRecord(body["data"]) ?? {}).some((v) => v !== null);
  return partial || statuses.some((c) => c >= 500 || c === 409);
}

/** The `data` of a reply. Any `errors` member fails it, whatever the status and partial data. */
async function dataOf(res: Response): Promise<Data> {
  let text: string;
  try {
    text = await res.text();
  } catch (err) {
    throw new MondayError(`${LABEL}: the reply was cut off (${messageOf(err)})`, true);
  }
  const body = asRecord(jsonOrUndefined(text));
  const errors = arrayOf(body?.["errors"]);
  if (res.ok && errors.length === 0) {
    const data = asRecord(body?.["data"]);
    if (data === undefined) throw new MondayError(`${LABEL}: malformed response`, true);
    return data;
  }
  const failed = body ?? {};
  throw new MondayError(failureText(res, failed, errors), isUnsure(res.status, failed, errors));
}

/** monday's messages are its own text, so the token is cut from whatever leaves here. */
function withoutToken(err: unknown, token: string, suffix = ""): Error {
  return new Error(`${messageOf(err).split(token).join("[redacted]")}${suffix}`);
}

/** One query. Values go in `variables`, never into the query text. */
export async function mondayRead(query: string, variables: Variables): Promise<Data> {
  const token = requireProcessEnv("MONDAY_API_TOKEN");
  try {
    return await dataOf(await post(token, JSON.stringify({ query, variables }), true));
  } catch (err) {
    throw withoutToken(err, token);
  }
}

/** A lost reply is asked for once more under the same key, so monday cannot carry it out twice. */
async function sendOnceOrTwice(token: string, body: string): Promise<Response> {
  const key = crypto.randomUUID();
  try {
    return await post(token, body, false, key);
  } catch (err) {
    if (!(err instanceof NoReply)) throw err;
  }
  try {
    return await post(token, body, false, key);
  } catch (err) {
    // The first attempt may have arrived, whatever happened to the second.
    throw new MondayError(messageOf(err), true);
  }
}

/** One mutation; resolves with the object under `field`. A failure says whether it may have run. */
export async function mondayWrite(
  query: string,
  variables: Variables,
  field: string,
): Promise<Data> {
  const token = requireProcessEnv("MONDAY_API_TOKEN");
  const unsure = "; the change may have been applied, read the item back before calling again";
  try {
    const res = await sendOnceOrTwice(token, JSON.stringify({ query, variables }));
    const result = asRecord((await dataOf(res))[field]);
    if (result === undefined) {
      throw new MondayError(`${LABEL}: the reply does not show the change`, true);
    }
    return result;
  } catch (err) {
    const sure = err instanceof MondayError && !err.unsure;
    throw withoutToken(err, token, sure ? "; the change was not applied" : unsure);
  }
}
