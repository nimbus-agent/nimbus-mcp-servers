/**
 * The shared JSON client gives up on a read the server stops answering.
 *
 * Its default transport was the global `fetch` with no time limit, so against a server that
 * accepts the connection and never answers, every connector built on it (airflow, databricks,
 * dependencytrack, elasticsearch, kubecost, metabase, opencost, salesforce, zendesk and more)
 * waited for ever. These tests use a real local server, since the limit has to end a real request.
 * A write keeps no limit: cutting it off would hide whether it was applied.
 */

import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import {
  createJsonGetter,
  createJsonSender,
  DEFAULT_TIMEOUT_MS,
  type JsonApiConfig,
} from "./env-json-api.ts";

let server: ReturnType<typeof Bun.serve>;
let base: string;

beforeAll(() => {
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const path = new URL(req.url).pathname;
      if (path === "/ok") return new Response('{"ok":true}');
      if (path === "/signin") {
        return new Response("<!doctype html><html><body>Sign in</body></html>", {
          headers: { "content-type": "text/html" },
        });
      }
      if (path === "/commented") {
        return new Response(
          "\uFEFF <!-- served by the proxy -->\n<!-- v2 --><!doctype html><html></html>",
        );
      }
      if (path === "/open-comment") return new Response("<!-- never closed <html>");
      // Half the limit, a same-origin redirect, then half the limit again before the answer.
      if (path === "/slow-redirect") {
        return new Promise<Response>((done) =>
          setTimeout(
            () => done(new Response(null, { status: 302, headers: { location: "/slow-ok" } })),
            250,
          ),
        );
      }
      if (path === "/slow-ok") {
        return new Promise<Response>((done) =>
          setTimeout(() => done(new Response('{"ok":true}')), 250),
        );
      }
      if (path === "/text") return new Response("pong");
      if (path === "/empty") return new Response("");
      if (path === "/stall") {
        // Headers and a first chunk, then nothing: a body that never ends.
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('{"items":['));
            },
          }),
        );
      }
      // Accept the request and never answer it.
      return new Promise<Response>(() => {});
    },
  });
  base = `http://127.0.0.1:${String(server.port)}`;
});

afterAll(async () => {
  await server.stop(true);
});

function config(extra: Partial<JsonApiConfig> = {}): JsonApiConfig {
  return { base, label: "Svc", headers: () => ({ Authorization: "Bearer t" }), ...extra };
}

describe("the shared JSON client's time limit", () => {
  it("is 15 seconds unless the connector sets one", () => {
    expect(DEFAULT_TIMEOUT_MS).toBe(15_000);
  });

  it("ends a read the server never answers, and says how long it waited", async () => {
    const get = createJsonGetter(config({ timeoutMs: 80 }));
    const started = Date.now();
    await expect(get("/hang")).rejects.toThrow("Svc: no answer within 80 ms");
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it("ends a read whose body stalls after the headers", async () => {
    const get = createJsonGetter(config({ timeoutMs: 80 }));
    await expect(get("/stall")).rejects.toThrow("Svc: no answer within 80 ms");
  });

  it("does not cut a write off, which would hide whether it was applied", async () => {
    const original = globalThis.fetch;
    const signals: (AbortSignal | null | undefined)[] = [];
    globalThis.fetch = ((_url: string, init?: RequestInit) => {
      signals.push(init?.signal);
      return Promise.resolve(new Response("{}"));
    }) as unknown as typeof fetch;
    try {
      await createJsonSender(config({ timeoutMs: 80 }))("POST", "/hang", { a: 1 });
      await createJsonGetter(config({ timeoutMs: 80 }))("/ok");
    } finally {
      globalThis.fetch = original;
    }
    expect(signals.map((signal) => signal instanceof AbortSignal)).toEqual([false, true]);
  });

  it("is on the whole answer: a redirect does not start it again", async () => {
    // 250 ms to the redirect and 250 ms more to the answer: 500 ms in all, against a limit of
    // 400. With a limit per hop this read succeeded.
    const get = createJsonGetter(config({ timeoutMs: 400 }));
    await expect(get("/slow-redirect")).rejects.toThrow("Svc: no answer within 400 ms");
    // The same route is fine under a limit the whole answer fits in.
    expect(await createJsonGetter(config({ timeoutMs: 5_000 }))("/slow-redirect")).toEqual({
      ok: true,
    });
  });

  it("words whole seconds as seconds", async () => {
    const get = createJsonGetter(config({ timeoutMs: 1_000 }));
    await expect(get("/hang")).rejects.toThrow("Svc: no answer within 1 s");
  });

  it("leaves a request that is answered in time alone", async () => {
    const get = createJsonGetter(config({ timeoutMs: 5_000 }));
    expect(await get("/ok")).toEqual({ ok: true });
  });

  it("does not touch a transport the connector supplies itself", async () => {
    const seen: RequestInit[] = [];
    const get = createJsonGetter(
      config({
        timeoutMs: 80,
        fetch: (_url, init) => {
          seen.push(init);
          return Promise.resolve(new Response('{"own":true}'));
        },
      }),
    );
    expect(await get("/hang")).toEqual({ own: true });
    expect(seen[0]?.signal ?? undefined).toBeUndefined();
  });

  it("passes a supplied transport's own timeout on as it is", async () => {
    const get = createJsonGetter(
      config({ fetch: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(60) }) }),
    );
    const failure = await get("/hang").then(
      () => undefined,
      (err: unknown) => err,
    );
    expect((failure as Error).name).toBe("TimeoutError");
    expect((failure as Error).message).not.toContain("no answer within");
  });
});

describe("a read whose 2xx body is not JSON", () => {
  const failureOf = (path: string): Promise<Error> =>
    createJsonGetter(config())(path).then(
      () => new Error("the read resolved"),
      (err: unknown) => err as Error,
    );

  it("says an HTML page is not the service's answer, and repeats none of it", async () => {
    // What an expired SSO session, a proxy or a captive portal answers with status 200. It used
    // to fail as `JSON Parse error: Unrecognized token '<'`.
    const failure = await failureOf("/signin");
    expect(failure.message).toBe(
      "Svc answered with an HTML page where JSON was expected. That is usually a sign-in or " +
        "proxy page: check the address, and that the credential is still valid.",
    );
    expect(failure.message).not.toContain("Sign in");
  });

  it("knows a page that starts with comments or a byte order mark, and not an unclosed comment", async () => {
    expect((await failureOf("/commented")).message).toStartWith(
      "Svc answered with an HTML page where JSON was expected.",
    );
    expect((await failureOf("/open-comment")).message).toBe(
      "Svc answered with a body that is not JSON.",
    );
  });

  it("names the service for any other body that is not JSON, and for an empty one", async () => {
    expect((await failureOf("/text")).message).toBe("Svc answered with a body that is not JSON.");
    expect((await failureOf("/empty")).message).toBe("Svc answered with a body that is not JSON.");
  });

  it("leaves a write's answer alone: applied is applied, whatever came back", async () => {
    const send = createJsonSender(config());
    expect(await send("POST", "/signin", {})).toEqual({});
  });
});
