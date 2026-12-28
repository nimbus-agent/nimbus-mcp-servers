/** `fetch` answered from a script, with every request recorded. */

/** One request the stub saw. */
export interface RecordedRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body: string | undefined;
  /** The `redirect` mode the caller asked for, when it set one. */
  readonly redirect?: "follow" | "error" | "manual" | undefined;
}

/** What the stub should reply with. A bare string is a 200 with that body. */
export type StubReply =
  | string
  | {
      readonly status?: number;
      readonly body?: string;
      /** Response headers, e.g. a `Location` for a 3xx. */
      readonly headers?: Record<string, string>;
    };

export interface FetchStub {
  /** Requests seen so far, in order. */
  readonly calls: RecordedRequest[];
  /** The single request seen. Throws unless there was exactly one. */
  readonly only: RecordedRequest;
  /** Put `globalThis.fetch` back. Call from `afterEach`. */
  restore(): void;
}

/** The three forms `fetch` accepts as its first argument. */
type FetchInput = Request | string | URL;

/**
 * The URL of a fetch argument, whichever of the three forms it takes.
 *
 * `String(input)` covers a string and a URL but stringifies a `Request` to
 * `[object Object]`, so a connector calling `fetch(new Request(url))` would
 * have every URL assertion in the tree silently compare against that.
 */
function requestUrl(input: FetchInput): string {
  if (typeof input === "string") {
    return input;
  }
  return input instanceof URL ? input.href : input.url;
}

function headerRecord(init: RequestInit | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  const raw = init?.headers;
  if (raw === undefined) {
    return out;
  }
  if (Array.isArray(raw)) {
    for (const [k, v] of raw) {
      if (k !== undefined && v !== undefined) {
        out[k.toLowerCase()] = v;
      }
    }
    return out;
  }
  if (raw instanceof Headers) {
    raw.forEach((v, k) => {
      out[k.toLowerCase()] = v;
    });
    return out;
  }
  for (const [k, v] of Object.entries(raw)) {
    out[k.toLowerCase()] = String(v);
  }
  return out;
}

/**
 * Replace `globalThis.fetch` with a recording stub.
 *
 * `reply` is either a fixed reply for every request, or a function of the
 * request — enough for the tools that make two calls and need different bodies
 * back. Returning `undefined` from the function fails the test loudly rather
 * than silently answering 200, so an unexpected URL is never mistaken for a
 * passing assertion.
 */
export function stubFetch(
  reply: StubReply | ((req: RecordedRequest) => StubReply | undefined),
): FetchStub {
  const original = globalThis.fetch;
  const calls: RecordedRequest[] = [];
  /** Record one request and build its reply. Throws on a request `reply` does not answer. */
  const answer = (input: FetchInput, init?: RequestInit): Response => {
    const req: RecordedRequest = {
      url: requestUrl(input),
      method: init?.method ?? "GET",
      headers: headerRecord(init),
      body: typeof init?.body === "string" ? init.body : undefined,
      redirect: init?.redirect,
    };
    calls.push(req);
    const chosen = typeof reply === "function" ? reply(req) : reply;
    if (chosen === undefined) {
      throw new Error(`unexpected request: ${req.method} ${req.url}`);
    }
    const spec = typeof chosen === "string" ? { body: chosen } : chosen;
    return new Response(spec.body ?? "{}", {
      status: spec.status ?? 200,
      ...(spec.headers === undefined ? {} : { headers: spec.headers }),
    });
  };
  // Real fetch rejects and never throws, so a throw from `answer` (an unexpected request, a
  // throwing reply, a bad status) is turned into that same rejection by the `.then`.
  const stub = (input: FetchInput, init?: RequestInit) =>
    Promise.resolve().then(() => answer(input, init));
  globalThis.fetch = stub as typeof globalThis.fetch;

  return {
    calls,
    get only(): RecordedRequest {
      if (calls.length !== 1) {
        throw new Error(`expected exactly 1 request, saw ${String(calls.length)}`);
      }
      const first = calls[0];
      if (first === undefined) {
        throw new Error("expected exactly 1 request, saw none");
      }
      return first;
    },
    restore(): void {
      globalThis.fetch = original;
    },
  };
}

/** Each request a stub saw, as `METHOD url`, in order. */
export const requestLog = (stub: FetchStub): string[] =>
  stub.calls.map((c) => `${c.method} ${c.url}`);
