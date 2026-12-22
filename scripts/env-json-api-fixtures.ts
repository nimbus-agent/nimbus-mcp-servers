/** The variables and the recording `fetch` the env-token JSON API tests share. */

export const ENV = "NIMBUS_TEST_ENV_JSON_API_TOKEN";

export const BASE_ENV = "NIMBUS_TEST_ENV_JSON_API_BASE";

/** Records the requests made and replies with a canned response. */
export function stubFetch(reply: { status?: number; body?: string }): { calls: Request[] } {
  const calls: Request[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push(
      input instanceof Request ? new Request(input, init) : new Request(String(input), init),
    );
    return new Response(reply.body ?? "{}", { status: reply.status ?? 200 });
  }) as typeof globalThis.fetch;
  return { calls };
}
