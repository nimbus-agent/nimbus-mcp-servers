/** Key files, sign-in replies and request paths the Google transport cannot use. */

import { describe, expect, test } from "bun:test";
import { caught, stubSpawn } from "../../../scripts/connector-tool-harness.ts";
import { type GoogleApiError, type GoogleFetch, googleClient } from "../src/google-api.ts";

function fakeFetch(replies: Response[]) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetch: GoogleFetch = async (url, init) => {
    calls.push({ url, init });
    const next = replies.shift();
    if (next === undefined) throw new Error(`unexpected request to ${url}`);
    return next;
  };
  return { fetch, calls };
}

/** A client whose key file is `file`; gcloud is never asked. */
function withKey(file: Record<string, unknown>, replies: Response[] = []) {
  const f = fakeFetch(replies);
  const call = googleClient({
    fetch: f.fetch,
    env: () => ({ GOOGLE_APPLICATION_CREDENTIALS: "/k.json" }),
    readFile: async () => JSON.stringify(file),
  });
  return { calls: f.calls, send: () => call("recommender", "GET", "/v1/a", {}) };
}

const serviceAccount = (privateKey: string) => ({
  type: "service_account",
  client_email: "bot@p.iam.gserviceaccount.com",
  private_key: privateKey,
});

const pem = (base64: string) =>
  `-----BEGIN PRIVATE KEY-----\n${base64}\n-----END PRIVATE KEY-----\n`;

const user = { type: "authorized_user", client_id: "c", client_secret: "s", refresh_token: "r" };

describe("a key file that cannot sign", () => {
  test.each([
    ["no PEM armour", "abc", "is not a PKCS#8 PEM key"],
    ["base64 that does not decode", pem("AAA=A"), "is not a PKCS#8 PEM key"],
    ["bytes that are not an RSA key", pem("AAAA"), "could not be loaded as an RSA key"],
  ])("%s is refused before any request", async (_name, privateKey, message) => {
    const k = withKey(serviceAccount(privateKey));
    expect((await caught(k.send())).message).toContain(message);
    expect(k.calls).toEqual([]);
  });

  test("an authorized_user file with a field missing is refused before any request", async () => {
    const k = withKey({ ...user, refresh_token: "" });
    expect((await caught(k.send())).message).toContain("without client_id, client_secret or");
    expect(k.calls).toEqual([]);
  });
});

describe("replies that are not JSON", () => {
  test("a 200 from the token host has no access token", async () => {
    const k = withKey(user, [new Response("<html>", { status: 200 })]);
    expect((await caught(k.send())).message).toBe("Google sign-in returned no access token");
  });

  test("an API error keeps its status with no reason", async () => {
    const k = withKey(user, [
      new Response(JSON.stringify({ access_token: "t" })),
      new Response("<html>", { status: 502 }),
    ]);
    const error = (await caught(k.send())) as GoogleApiError;
    expect([error.status, error.reason]).toEqual([502, null]);
  });
});

describe("with nothing injected for gcloud", () => {
  test("gcloud config-helper is asked for the token", async () => {
    const spawn = stubSpawn({
      stdout: JSON.stringify({ credential: { access_token: "from-gcloud" } }),
    });
    try {
      const f = fakeFetch([new Response("{}")]);
      await googleClient({ fetch: f.fetch, env: () => ({}) })("recommender", "GET", "/v1/a", {});
      expect(spawn.calls.map((c) => c.command)).toEqual([
        ["gcloud", "config", "config-helper", "--format=json"],
      ]);
      expect(new Headers(f.calls[0]?.init.headers).get("authorization")).toBe("Bearer from-gcloud");
    } finally {
      spawn.restore();
    }
  });
});

describe("a path the URL parser would rewrite", () => {
  // The parser drops tabs and newlines and reads "\" as "/", after which these climb out of /v1/.
  test.each(["/v1/.\t./x", "/v1/.\n./x", "/v1/..\\..\\x"])(
    "%j never reaches the network",
    async (path) => {
      const f = fakeFetch([]);
      const call = googleClient({ fetch: f.fetch, env: () => ({}), gcloudToken: async () => ({}) });
      expect((await caught(call("recommender", "GET", path, {}))).message).toContain("would leave");
      expect(f.calls).toEqual([]);
    },
  );
});

describe("a request that times out", () => {
  const signIn = () => Promise.resolve({ credential: { access_token: "tok" } });
  const failed = (
    method: "GET" | "POST" | "PATCH" | "DELETE",
    reply: () => Promise<Response>,
    opts?: { read: boolean },
  ) =>
    caught(
      googleClient({ fetch: reply, env: () => ({}), gcloudToken: signIn })(
        "recommender",
        method,
        "/v1/a",
        {},
        {},
        opts,
      ),
    );
  const timeout = () =>
    Promise.reject(new DOMException("The operation timed out.", "TimeoutError"));
  const stalled = async () =>
    new Response(
      new ReadableStream({ pull: (c) => c.error(new DOMException("t", "TimeoutError")) }),
    );

  test("says a write may have been applied, before the headers or in the body", async () => {
    for (const method of ["POST", "PATCH", "DELETE"] as const) {
      for (const reply of [timeout, stalled]) {
        expect((await failed(method, reply)).message).toBe(
          `Google recommender ${method} /v1/a: no answer in time; the change may have been applied, read it back before retrying`,
        );
      }
    }
  });

  test("says nothing of the kind for a read, a POST that reads included", async () => {
    expect((await failed("GET", timeout)).message).toBe("The operation timed out.");
    expect((await failed("POST", timeout, { read: true })).message).toBe(
      "The operation timed out.",
    );
  });

  test("a redirect says the same of a POST that writes, and not of one that reads", async () => {
    const redirect = async () => new Response(null, { status: 302, headers: { location: "/b" } });
    const unsure = "the change may or may not have been applied";
    expect((await failed("POST", redirect)).message).toContain(unsure);
    expect((await failed("POST", redirect, { read: true })).message).not.toContain(unsure);
  });
});
