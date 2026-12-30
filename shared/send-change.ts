/** Sending one change and saying, when it fails, whether it can have been carried out. */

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
  const unsure = mayHaveApplied(change);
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

/** What is known of a change whose answer never came. Names it as {@link sendChange} does. */
export function mayHaveApplied(change = "change"): string {
  return `the ${change} may have been applied, read it back before retrying`;
}

/**
 * `send`'s result, with a timeout reworded to say the change may have been applied: for a connector
 * with a transport of its own, whose timeout is a bare "The operation was aborted." Call it around
 * a write's own request only. A timeout before that, at sign-in say, sent no change. Every other
 * failure passes as it is.
 */
export async function orMayHaveApplied<T>(label: string, send: () => Promise<T>): Promise<T> {
  try {
    return await send();
  } catch (err) {
    // AbortError from the SDK's fetchWithTimeout, TimeoutError from AbortSignal.timeout.
    const expired =
      err instanceof Error && (err.name === "AbortError" || err.name === "TimeoutError");
    if (!expired) throw err;
    throw new Error(`${label}: no answer in time; ${mayHaveApplied()}`, { cause: err });
  }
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
