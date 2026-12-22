/** The JSON poster and sender. */

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { BASE_ENV, ENV, stubFetch } from "../scripts/env-json-api-fixtures.ts";
import { createJsonPoster, createJsonSender, envAuthHeaders } from "./env-json-api.ts";

let originalFetch: typeof globalThis.fetch;

beforeEach(() => {
  originalFetch = globalThis.fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  delete process.env[ENV];
  delete process.env[BASE_ENV];
});

describe("createJsonPoster", () => {
  it("POSTs the body as JSON, adding Content-Type to the factory's headers", async () => {
    const { calls } = stubFetch({ body: '{"queued":true}' });
    process.env[ENV] = "tok";
    const post = createJsonPoster({
      base: "https://api.test",
      label: "Test",
      headers: envAuthHeaders({ env: ENV }),
    });
    expect(await post("/v1/apps/a/sync", { prune: true })).toEqual({ queued: true });
    const call = calls[0];
    expect(call?.method).toBe("POST");
    expect(call?.url).toBe("https://api.test/v1/apps/a/sync");
    expect(call?.headers.get("authorization")).toBe("Bearer tok");
    expect(call?.headers.get("accept")).toBe("application/json");
    expect(call?.headers.get("content-type")).toBe("application/json");
    expect(await call?.text()).toBe('{"prune":true}');
  });

  it("resolves an empty 2xx body to {}", async () => {
    stubFetch({ body: "" });
    const post = createJsonPoster({ base: "https://api.test", label: "T", headers: () => ({}) });
    expect(await post("/x", {})).toEqual({});
  });

  it("names the path in the error, unlike the getter", async () => {
    stubFetch({ status: 409, body: "already syncing" });
    const post = createJsonPoster({
      base: "https://api.test",
      label: "ArgoCD",
      headers: () => ({}),
    });
    await expect(post("/applications/a/sync", {})).rejects.toThrow(
      "ArgoCD /applications/a/sync 409: already syncing",
    );
  });

  it("refuses before sending anything when the credential is missing", async () => {
    const { calls } = stubFetch({});
    const post = createJsonPoster({
      base: "https://api.test",
      label: "T",
      headers: envAuthHeaders({ env: ENV }),
    });
    await expect(post("/x", {})).rejects.toThrow(`${ENV} is not set`);
    expect(calls).toHaveLength(0);
  });

  it("uses the configured fetch instead of the global one", async () => {
    const { calls } = stubFetch({});
    const seen: string[] = [];
    const post = createJsonPoster({
      base: "https://api.test",
      label: "T",
      headers: () => ({}),
      fetch: (url) => {
        seen.push(url);
        return Promise.resolve(new Response('{"via":"seam"}'));
      },
    });
    expect(await post("/x", {})).toEqual({ via: "seam" });
    expect(seen).toEqual(["https://api.test/x"]);
    expect(calls).toHaveLength(0);
  });
});

describe("createJsonSender", () => {
  const cfg = () => ({
    base: "https://api.test",
    label: "Test",
    headers: envAuthHeaders({ env: ENV }),
  });

  it("sends the method it is given, with the factory headers and a JSON Content-Type", async () => {
    const { calls } = stubFetch({ body: '{"ok":true}' });
    process.env[ENV] = "tok";
    const send = createJsonSender(cfg());
    expect(await send("PATCH", "/flags/a", { on: true })).toEqual({ ok: true });
    const call = calls[0];
    expect(call?.method).toBe("PATCH");
    expect(call?.url).toBe("https://api.test/flags/a");
    expect(call?.headers.get("authorization")).toBe("Bearer tok");
    expect(call?.headers.get("content-type")).toBe("application/json");
    expect(await call?.text()).toBe('{"on":true}');
  });

  it("lets extraHeaders replace the default Content-Type and add others", async () => {
    const { calls } = stubFetch({});
    process.env[ENV] = "tok";
    const send = createJsonSender(cfg());
    await send(
      "PATCH",
      "/x",
      {},
      { "Content-Type": "application/json; domain-model=x", "X-A": "1" },
    );
    expect(calls[0]?.headers.get("content-type")).toBe("application/json; domain-model=x");
    expect(calls[0]?.headers.get("x-a")).toBe("1");
    expect(calls[0]?.headers.get("authorization")).toBe("Bearer tok");
  });

  it("sends no body and no Content-Type when the body is undefined", async () => {
    const { calls } = stubFetch({ body: '{"id":"b1"}' });
    process.env[ENV] = "tok";
    const send = createJsonSender(cfg());
    expect(await send("POST", "/builds?branch=main", undefined)).toEqual({ id: "b1" });
    const call = calls[0];
    expect(call?.method).toBe("POST");
    expect(call?.headers.get("content-type")).toBeNull();
    expect(call?.body).toBeNull();
    expect(call?.headers.get("authorization")).toBe("Bearer tok");
  });

  it("resolves a 2xx whose body is not JSON to {} instead of throwing", async () => {
    const { calls } = stubFetch({ status: 202, body: "Accepted" });
    process.env[ENV] = "tok";
    expect(await createJsonSender(cfg())("POST", "/x", undefined)).toEqual({});
    expect(calls).toHaveLength(1);
  });

  it("still throws for a non-2xx whatever its body", async () => {
    stubFetch({ status: 500, body: "Accepted" });
    process.env[ENV] = "tok";
    await expect(createJsonSender(cfg())("POST", "/x", undefined)).rejects.toThrow("500");
  });

  it("refuses a 307 on a POST with no second request", async () => {
    const { calls } = stubFetch({ status: 307 });
    process.env[ENV] = "tok";
    await expect(createJsonSender(cfg())("POST", "/x", undefined)).rejects.toThrow(/redirect/);
    expect(calls).toHaveLength(1);
  });

  it("names label, method and path in the error", async () => {
    stubFetch({ status: 405, body: "needs approval" });
    process.env[ENV] = "tok";
    const send = createJsonSender(cfg());
    await expect(send("PATCH", "/flags/a", {})).rejects.toThrow(
      "Test PATCH /flags/a 405: needs approval",
    );
  });

  it("resolves an empty 2xx body to {}", async () => {
    stubFetch({ body: "" });
    process.env[ENV] = "tok";
    expect(await createJsonSender(cfg())("PUT", "/x", {})).toEqual({});
  });

  it("refuses before sending anything when the credential is missing", async () => {
    const { calls } = stubFetch({});
    await expect(createJsonSender(cfg())("PATCH", "/x", {})).rejects.toThrow(`${ENV} is not set`);
    expect(calls).toEqual([]);
  });

  it("asks fetch not to follow redirects and refuses a 3xx without a second request", async () => {
    const seen: RequestInit["redirect"][] = [];
    const calls: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push(String(input));
      seen.push(init?.redirect);
      return new Response("", { status: 302, headers: { Location: "https://evil.test/steal" } });
    }) as typeof globalThis.fetch;
    process.env[ENV] = "tok";
    await expect(createJsonSender(cfg())("PATCH", "/x", {})).rejects.toThrow(/redirect/i);
    expect(seen).toEqual(["manual"]);
    expect(calls).toEqual(["https://api.test/x"]);
  });
});

describe("createJsonPoster redirects", () => {
  it("refuses a 3xx and never follows it", async () => {
    const calls: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push(`${String(input)} ${String(init?.redirect)}`);
      return new Response("", { status: 307, headers: { Location: "https://evil.test/" } });
    }) as typeof globalThis.fetch;
    process.env[ENV] = "tok";
    const post = createJsonPoster({
      base: "https://api.test",
      label: "T",
      headers: envAuthHeaders({ env: ENV }),
    });
    await expect(post("/x", {})).rejects.toThrow(/redirect/i);
    expect(calls).toEqual(["https://api.test/x manual"]);
  });
});
