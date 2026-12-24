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
