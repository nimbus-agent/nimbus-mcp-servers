/** Sending one change and saying, when it fails, whether it can have been carried out. */

export const CHANGE_MAY_HAVE_BEEN_APPLIED = "may have been applied, read it back before retrying";

/** A reply's status and text, with the service's own reason taken from it by the caller. */
export type RefusalText = (status: number, text: string) => string;

/**
 * Sends one change and resolves with the reply text on a 2xx. A 4xx means the service refused it,
 * so nothing changed. After any other failure (a timeout, a redirect, a 5xx) it may have been
 * carried out, and the error says so. `change` names it: "suspend", "resolve".
 *
 * Settings are the caller's to check first: a missing one thrown from `send` would be reported as
 * a request that may have run.
 */
export async function sendChange(
  change: string,
  send: () => Promise<Response>,
  refusal: RefusalText,
): Promise<string> {
  const unsure = `the ${change} ${CHANGE_MAY_HAVE_BEEN_APPLIED}`;
  let status: number;
  let text: string;
  try {
    const res = await send();
    status = res.status;
    text = await res.text();
  } catch (err) {
    throw new Error(`${err instanceof Error ? err.message : String(err)}; ${unsure}`);
  }
  if (status >= 200 && status < 300) return text;
  const applied = status >= 400 && status < 500 ? `the ${change} was not applied` : unsure;
  throw new Error(`${refusal(status, text)}; ${applied}`);
}

/** `text` as JSON, or undefined when it is not. */
export function jsonOrUndefined(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** What a read after an applied change gave, or why it failed: never thrown, the change ran. */
export async function readBack<T>(
  read: () => Promise<T>,
): Promise<{ readonly after?: T; readonly confirmError?: string }> {
  try {
    return { after: await read() };
  } catch (err) {
    return { confirmError: err instanceof Error ? err.message : String(err) };
  }
}
