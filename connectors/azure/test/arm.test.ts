import { describe, expect, test } from "bun:test";
import {
  caught,
  jsonResponse,
  queuedFetch,
  stubSpawn,
} from "../../../scripts/connector-tool-harness.ts";
import { ARM_BASE, ArmError, type ArmFetch, armClient, skipTokenOf } from "../src/arm.ts";

const TENANT = "11111111-1111-1111-1111-111111111111";
const SECRET = "s3cr3t-value-never-shown";
const SP_ENV = {
  AZURE_TENANT_ID: TENANT,
  AZURE_CLIENT_ID: "client-1",
  AZURE_CLIENT_SECRET: SECRET,
};

const tokenReply = (token = "tok-1", expiresIn = 3600) =>
  new Response(JSON.stringify({ access_token: token, expires_in: expiresIn }), { status: 200 });

describe("the service-principal token", () => {
  test("is fetched from the login host with a form body, then sent as a bearer token to ARM", async () => {
    const f = queuedFetch([tokenReply(), jsonResponse({ ok: 1 })]);
    const arm = armClient({ fetch: f.fetch, env: () => SP_ENV, now: () => 1_000 });
    const r = await arm("GET", "/subscriptions/x/providers/A", {
      "api-version": "2026-06-01",
      $top: "a&b=c",
    });
    expect(r).toEqual({ status: 200, body: { ok: 1 } });
    const [token, call] = f.calls;
    expect(token?.url).toBe(`https://login.microsoftonline.com/${TENANT}/oauth2/v2.0/token`);
    expect(token?.init.method).toBe("POST");
    expect(token?.init.redirect).toBe("manual");
    expect(String(token?.init.body)).toContain("grant_type=client_credentials");
    expect(String(token?.init.body)).toContain(
      "scope=https%3A%2F%2Fmanagement.azure.com%2F.default",
    );
    expect(call?.url).toBe(
      `${ARM_BASE}/subscriptions/x/providers/A?api-version=2026-06-01&$top=a%26b%3Dc`,
    );
    expect(call?.init.redirect).toBe("manual");
    expect(new Headers(call?.init.headers).get("authorization")).toBe("Bearer tok-1");
  });

  test("is reused while it lives, refreshed when it is 60 s from expiring, and dropped on a 401", async () => {
    let now = 0;
    const f = queuedFetch([
      tokenReply("a", 3600),
      jsonResponse({}),
      jsonResponse({}),
      tokenReply("b", 3600),
      jsonResponse({}),
      jsonResponse({}, 401),
      tokenReply("c", 3600),
      jsonResponse({}),
    ]);
    const arm = armClient({ fetch: f.fetch, env: () => SP_ENV, now: () => now });
    await arm("GET", "/a", { "api-version": "1" });
    now = 3_000_000;
    await arm("GET", "/a", { "api-version": "1" });
    now = 3_541_000;
    await arm("GET", "/a", { "api-version": "1" });
    expect((await caught(arm("GET", "/a", { "api-version": "1" }))).message).toContain("401");
    await arm("GET", "/a", { "api-version": "1" });
    const auth = f.calls
      .filter((c) => c.url.startsWith(ARM_BASE))
      .map((c) => new Headers(c.init.headers).get("authorization"));
    expect(auth).toEqual(["Bearer a", "Bearer a", "Bearer b", "Bearer b", "Bearer c"]);
  });

  test("a partial set of the three variables is an error naming the missing ones, before any request", async () => {
    const f = queuedFetch([]);
    let azCalled = false;
    const arm = armClient({
      fetch: f.fetch,
      env: () => ({
        AZURE_TENANT_ID: TENANT,
        AZURE_CLIENT_ID: " ",
        AZURE_CLIENT_SECRET: undefined,
      }),
      azToken: async () => {
        azCalled = true;
        return {};
      },
    });
    const e = await caught(arm("GET", "/a", { "api-version": "1" }));
    expect(e.message).toContain("AZURE_CLIENT_ID");
    expect(e.message).toContain("AZURE_CLIENT_SECRET");
    expect(f.calls).toHaveLength(0);
    expect(azCalled).toBe(false);
  });

  test("a refused token names the OAuth code only, never the secret, the form body or the reply", async () => {
    const f = queuedFetch([
      jsonResponse(
        { error: "invalid_client", error_description: `bad secret ${SECRET} trace` },
        401,
      ),
    ]);
    const e = await caught(
      armClient({ fetch: f.fetch, env: () => SP_ENV })("GET", "/a", { "api-version": "1" }),
    );
    expect(e.message).toContain("invalid_client");
    expect(e.message).toContain("401");
    expect(e.message).not.toContain(SECRET);
    expect(e.message).not.toContain("trace");
    expect(e.message).not.toContain("client_secret");
  });

  test("an OAuth code that is not a plain code is not quoted", async () => {
    const f = queuedFetch([jsonResponse({ error: "x <script> y" }, 400)]);
    const e = await caught(
      armClient({ fetch: f.fetch, env: () => SP_ENV })("GET", "/a", { "api-version": "1" }),
    );
    expect(e.message).toContain("400");
    expect(e.message).not.toContain("script");
  });

  test("a redirect from the login host is refused, so the secret is never re-sent", async () => {
    for (const status of [302, 307]) {
      const f = queuedFetch([
        new Response(null, { status, headers: { location: "https://evil.example/t" } }),
      ]);
      const e = await caught(
        armClient({ fetch: f.fetch, env: () => SP_ENV })("GET", "/a", { "api-version": "1" }),
      );
      expect(e.message).toContain("redirect");
      expect(f.calls).toHaveLength(1);
    }
  });
});

describe("the az fallback", () => {
  test("with no variable set, az's token is used and its expires_on read", async () => {
    let azCalls = 0;
    const f = queuedFetch([jsonResponse({}), jsonResponse({})]);
    const arm = armClient({
      fetch: f.fetch,
      env: () => ({}),
      now: () => 0,
      azToken: async () => {
        azCalls += 1;
        return { accessToken: "az-tok", expires_on: 3600 };
      },
    });
    await arm("GET", "/a", { "api-version": "1" });
    await arm("GET", "/a", { "api-version": "1" });
    expect(azCalls).toBe(1);
    expect(new Headers(f.calls[0]?.init.headers).get("authorization")).toBe("Bearer az-tok");
  });

  test("a token with no readable lifetime serves one call only", async () => {
    let azCalls = 0;
    const f = queuedFetch([jsonResponse({}), jsonResponse({})]);
    const arm = armClient({
      fetch: f.fetch,
      env: () => ({}),
      azToken: async () => {
        azCalls += 1;
        return { accessToken: "az-tok", expiresOn: "2026-12-21 12:00:00.000000" };
      },
    });
    await arm("GET", "/a", { "api-version": "1" });
    await arm("GET", "/a", { "api-version": "1" });
    expect(azCalls).toBe(2);
  });

  test("an az that never answers is abandoned at the token timeout", async () => {
    const arm = armClient({
      fetch: queuedFetch([]).fetch,
      env: () => ({}),
      azToken: () => new Promise(() => {}),
      tokenTimeoutMs: 20,
    });
    expect((await caught(arm("GET", "/a", { "api-version": "1" }))).message).toContain(
      "az account get-access-token did not answer",
    );
  });

  test("an az reply without a token is an error", async () => {
    const arm = armClient({
      fetch: queuedFetch([]).fetch,
      env: () => ({}),
      azToken: async () => ({}),
    });
    expect((await caught(arm("GET", "/a", { "api-version": "1" }))).message).toContain("az");
  });
});

describe("ARM requests", () => {
  const arm = (replies: Array<Response>) => {
    const f = queuedFetch([tokenReply(), ...replies]);
    return { call: armClient({ fetch: f.fetch, env: () => SP_ENV }), calls: f.calls };
  };

  test("a redirect is refused on GET and on POST", async () => {
    for (const method of ["GET", "POST"] as const) {
      const a = arm([new Response(null, { status: 302, headers: { location: `${ARM_BASE}/b` } })]);
      const e = await caught(
        a.call(method, "/a", { "api-version": "1" }, method === "POST" ? {} : undefined),
      );
      expect(e.message).toContain("redirect");
      expect(a.calls).toHaveLength(2);
    }
  });

  test("a 204, or a 2xx with an empty body, resolves body null", async () => {
    expect(
      await arm([new Response(null, { status: 204 })]).call("DELETE", "/a", { "api-version": "1" }),
    ).toEqual({
      status: 204,
      body: null,
    });
    expect(
      await arm([new Response("", { status: 200 })]).call("DELETE", "/a", { "api-version": "1" }),
    ).toEqual({
      status: 200,
      body: null,
    });
  });

  test("a JSON body is sent with its content type", async () => {
    const a = arm([jsonResponse({ id: 1 }, 201)]);
    expect(await a.call("PUT", "/a", { "api-version": "1" }, { x: 1 })).toEqual({
      status: 201,
      body: { id: 1 },
    });
    expect(a.calls[1]?.init.body).toBe('{"x":1}');
    expect(new Headers(a.calls[1]?.init.headers).get("content-type")).toBe("application/json");
  });

  test("a non-2xx is an ArmError with the status and a bounded snippet", async () => {
    const e = await caught(
      arm([jsonResponse({ error: { code: "NotFound", message: "x".repeat(900) } }, 404)]).call(
        "GET",
        "/b",
        { "api-version": "1" },
      ),
    );
    expect(e).toBeInstanceOf(ArmError);
    expect((e as ArmError).status).toBe(404);
    expect(e.message).toContain("Azure GET /b 404");
    expect(e.message.length).toBeLessThan(500);
  });

  test("a 429 keeps the first positive retry-after it finds", async () => {
    const cases: Array<[Record<string, string>, number | null]> = [
      [{ "x-ms-ratelimit-microsoft.costmanagement-qpu-retry-after": "12" }, 12],
      [{ "x-ms-ratelimit-microsoft.costmanagement-entity-retry-after": "7" }, 7],
      [{ "x-ms-ratelimit-microsoft.costmanagement-tenant-retry-after": "9" }, 9],
      [{ "retry-after": "5" }, 5],
      [{ "retry-after": "x" }, null],
      [{}, null],
    ];
    for (const [headers, seconds] of cases) {
      const e = await caught(
        arm([jsonResponse({}, 429, headers)]).call("POST", "/q", { "api-version": "1" }, {}),
      );
      expect((e as ArmError).retryAfterSeconds).toBe(seconds);
    }
  });

  test("a path that does not start with / never reaches the network", async () => {
    const a = arm([]);
    const e = await caught(a.call("GET", "evil.example/x", { "api-version": "1" }));
    expect(e.message).toContain("path");
    expect(a.calls).toHaveLength(0);
  });

  test("a stalled request is aborted at its timeout", async () => {
    const stalled: ArmFetch = (url, init) =>
      url.startsWith("https://login.microsoftonline.com/")
        ? Promise.resolve(tokenReply())
        : new Promise((_resolve, reject) => {
            init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
          });
    const tokenless = armClient({ fetch: stalled, env: () => SP_ENV });
    const e = await caught(
      tokenless("GET", "/a", { "api-version": "1" }, undefined, { timeoutMs: 20 }),
    );
    expect(e.message).toContain("aborted");
  });
});

describe("skipTokenOf", () => {
  test("reads $skiptoken in either case, else null", () => {
    expect(skipTokenOf(`${ARM_BASE}/x?api-version=1&$skiptoken=abc%3D`)).toBe("abc=");
    expect(skipTokenOf(`${ARM_BASE}/x?$skipToken=t2`)).toBe("t2");
    expect(skipTokenOf(null)).toBeNull();
    expect(skipTokenOf("not a url")).toBeNull();
    expect(skipTokenOf(`${ARM_BASE}/x?a=1`)).toBeNull();
  });
});

describe("sign-in replies and settings it cannot use", () => {
  test("a tenant id that is not one never reaches the network", async () => {
    const f = queuedFetch([]);
    const arm = armClient({
      fetch: f.fetch,
      env: () => ({ ...SP_ENV, AZURE_TENANT_ID: "a/b" }),
    });
    expect((await caught(arm("GET", "/subscriptions/x", {}))).message).toBe(
      "AZURE_TENANT_ID is not a tenant id or domain",
    );
    expect(f.calls).toEqual([]);
  });

  test("a 200 that is not JSON has no access token", async () => {
    const f = queuedFetch([new Response("<html>", { status: 200 })]);
    const arm = armClient({ fetch: f.fetch, env: () => SP_ENV });
    expect((await caught(arm("GET", "/subscriptions/x", {}))).message).toBe(
      "Azure sign-in returned no access token",
    );
  });

  test("with nothing injected for az, the az CLI is asked for an ARM token", async () => {
    const spawn = stubSpawn({ stdout: JSON.stringify({ accessToken: "from-az" }) });
    try {
      const f = queuedFetch([jsonResponse({})]);
      await armClient({ fetch: f.fetch, env: () => ({}) })("GET", "/subscriptions/x", {});
      expect(spawn.calls.map((c) => c.command)).toEqual([
        [
          "az",
          "account",
          "get-access-token",
          "--resource",
          "https://management.azure.com/",
          "-o",
          "json",
        ],
      ]);
      expect(new Headers(f.calls[0]?.init.headers).get("authorization")).toBe("Bearer from-az");
    } finally {
      spawn.restore();
    }
  });
});

describe("a request that times out", () => {
  const timeout = () => {
    throw new DOMException("The operation timed out.", "TimeoutError");
  };
  const stalled = () =>
    new Response(
      new ReadableStream({ pull: (c) => c.error(new DOMException("t", "TimeoutError")) }),
    );
  const failed = (
    method: "GET" | "PUT" | "POST" | "DELETE",
    reply: () => Response,
    opts?: { read: boolean },
  ) => {
    const { fetch } = queuedFetch([tokenReply(), reply]);
    return caught(
      armClient({ fetch, env: () => SP_ENV })(method, "/a", { "api-version": "1" }, {}, opts),
    );
  };

  test("says a write may have been applied, before the headers or in the body", async () => {
    for (const method of ["PUT", "POST", "DELETE"] as const) {
      for (const reply of [timeout, stalled]) {
        expect((await failed(method, reply)).message).toBe(
          `Azure ${method} /a: no answer in time; the change may have been applied, read it back before retrying`,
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

  test("nor for a sign-in, which sent no change", async () => {
    const { fetch } = queuedFetch([timeout]);
    const err = await caught(
      armClient({ fetch, env: () => SP_ENV })("PUT", "/a", { "api-version": "1" }, {}),
    );
    expect(err.message).toBe("The operation timed out.");
  });

  test("a redirect says the same of a POST that writes, and not of one that reads", async () => {
    const redirect = () => new Response(null, { status: 302, headers: { location: "/b" } });
    const unsure = "the change may or may not have been applied";
    expect((await failed("POST", redirect)).message).toContain(unsure);
    expect((await failed("POST", redirect, { read: true })).message).not.toContain(unsure);
  });
});
