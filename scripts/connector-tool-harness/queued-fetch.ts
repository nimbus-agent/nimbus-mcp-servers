/** An injected `fetch` answered from a queue, for a transport that takes its `fetch` as a part. */

export interface QueuedCall {
  readonly url: string;
  readonly init: RequestInit;
}

/** Answers each request with the next of `replies`; a request past the last one fails. */
export function queuedFetch(replies: Array<Response | (() => Response)>): {
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  calls: QueuedCall[];
} {
  const calls: QueuedCall[] = [];
  const fetch = (url: string, init: RequestInit): Promise<Response> => {
    calls.push({ url, init });
    const next = replies.shift();
    // What throws in here rejects, as a request that fails does.
    return new Promise((resolve) => {
      if (next === undefined) throw new Error(`unexpected request to ${url}`);
      resolve(typeof next === "function" ? next() : next);
    });
  };
  return { fetch, calls };
}

export const jsonResponse = (body: unknown, status = 200, headers?: Record<string, string>) =>
  new Response(JSON.stringify(body), { status, ...(headers === undefined ? {} : { headers }) });
