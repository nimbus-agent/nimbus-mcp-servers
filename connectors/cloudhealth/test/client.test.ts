import { afterEach, describe, expect, it } from "bun:test";
import {
  type FetchStub,
  type StubReply,
  stubFetch,
  withEnv,
} from "../../../scripts/connector-tool-harness.ts";
import { type CloudhealthClient, cloudhealthClient, withQuery } from "../src/client.ts";
import { API_KEY, calls, configured, graphqlOf, isLogin, LOGIN, TOKEN } from "./fixtures.ts";

const MINUTE = 60_000;
const QUERY = "query { budgets { id } }";

let http: FetchStub | undefined;
const realFetch = globalThis.fetch;

function serve(reply: StubReply = '{"data":{"ok":1}}', login: StubReply = LOGIN): FetchStub {
  http = stubFetch((req) => (isLogin(req) ? login : reply));
  return http;
}

const logins = (stub: FetchStub) => stub.calls.filter(isLogin);

afterEach(() => {
  http?.restore();
  http = undefined;
  globalThis.fetch = realFetch;
});

describe("the login", () => {
  it("sends the key in the body only, and the token it got as the bearer", async () => {
    const stub = serve();
    await configured(() => cloudhealthClient({ now: () => 0 }).query(QUERY));
    const login = logins(stub)[0];
    expect(graphqlOf(login).variables).toEqual({ apiKey: API_KEY });
    expect(graphqlOf(login).query).not.toContain(API_KEY);
    expect(JSON.stringify(login?.headers)).not.toContain(API_KEY);
    expect(login?.url).not.toContain(API_KEY);
    expect(JSON.stringify(calls(stub)[0]?.headers)).toContain(`Bearer ${TOKEN}`);
    expect(JSON.stringify(calls(stub)[0])).not.toContain(API_KEY);
  });

  it("is made once in 14 minutes, and once for calls made together", async () => {
    const stub = serve();
    let now = 0;
    const client = cloudhealthClient({ now: () => now });
    await configured(async () => {
      await Promise.all([client.query(QUERY), client.query(QUERY)]);
      now = 13 * MINUTE;
      await client.query(QUERY);
      expect(logins(stub)).toHaveLength(1);
      now = 14 * MINUTE;
      await client.query(QUERY);
    });
    expect(logins(stub)).toHaveLength(2);
  });

  it("is made again for another key", async () => {
    const stub = serve();
    const client = cloudhealthClient({ now: () => 0 });
    await configured(() => client.query(QUERY));
    await withEnv({ CLOUDHEALTH_API_KEY: "other" }, () => client.query(QUERY));
    expect(logins(stub).map((c) => graphqlOf(c).variables["apiKey"])).toEqual([API_KEY, "other"]);
  });

  it.each<[string, StubReply, string]>([
    ["an HTTP error", { status: 403, body: `bad key ${API_KEY}` }, "login failed (HTTP 403)"],
    [
      "a GraphQL error",
      JSON.stringify({ errors: [{ message: `bad key ${API_KEY}` }] }),
      "held no access token",
    ],
    ["a page that is not JSON", `<p>${API_KEY}</p>`, "login failed"],
  ])("never quotes the reply of a failed one: %s", async (_name, login, message) => {
    serve(undefined, login);
    const failed = await configured(() =>
      cloudhealthClient({ now: () => 0 })
        .query(QUERY)
        .then(() => "", String),
    );
    expect(failed).toContain(message);
    expect(failed).not.toContain(API_KEY);
  });

  it("is made again after a 401", async () => {
    let status = 401;
    http = stubFetch((req) => (isLogin(req) ? LOGIN : { status, body: '{"data":{"ok":1}}' }));
    const client = cloudhealthClient({ now: () => 0 });
    await configured(async () => {
      await expect(client.query(QUERY)).rejects.toThrow("401");
      status = 200;
      await client.query(QUERY);
    });
    expect(logins(http)).toHaveLength(2);
  });

  it("is made again after a GraphQL error, which may be an expired token", async () => {
    const stub = serve('{"errors":[{"message":"expired"}]}');
    const client = cloudhealthClient({ now: () => 0 });
    await configured(async () => {
      await expect(client.query(QUERY)).rejects.toThrow("expired");
      await expect(client.query(QUERY)).rejects.toThrow("expired");
    });
    expect(logins(stub)).toHaveLength(2);
  });

  it("asks for nothing without a key", async () => {
    const stub = serve();
    await withEnv({ CLOUDHEALTH_API_KEY: undefined }, () =>
      expect(cloudhealthClient({ now: () => 0 }).query(QUERY)).rejects.toThrow(
        "CLOUDHEALTH_API_KEY is not set",
      ),
    );
    expect(stub.calls).toHaveLength(0);
  });
});

describe("a GraphQL reply", () => {
  const failed = JSON.stringify({ data: { ok: 1 }, errors: [{ message: "bad" }] });

  it("is an error when it says so on a 200", async () => {
    serve(failed);
    const client = cloudhealthClient({ now: () => 0 });
    await configured(async () => {
      await expect(client.query(QUERY)).rejects.toThrow("CloudHealth: bad");
      await expect(client.mutate(QUERY)).rejects.toThrow(
        "CloudHealth: bad; the change may have been applied, read it back before retrying",
      );
    });
  });

  it("is an error without data", async () => {
    serve("{}");
    await configured(() =>
      expect(cloudhealthClient({ now: () => 0 }).query(QUERY)).rejects.toThrow(
        "CloudHealth's GraphQL reply has no data",
      ),
    );
  });
});

describe("a change whose outcome is unknown", () => {
  const UNSURE = "the change may have been applied, read it back before retrying";
  const mutate = () =>
    configured(() =>
      cloudhealthClient({ now: () => 0 })
        .mutate(QUERY)
        .then(() => "", String),
    );

  it.each<[string, StubReply]>([
    ["an empty reply", { status: 200, body: "" }],
    ["a page", "<p>hello</p>"],
    ["no data", '{"data":null}'],
    ["a gateway timeout", { status: 504, body: "timeout" }],
  ])("says so after %s", async (_name, reply) => {
    serve(reply);
    expect(await mutate()).toContain(UNSURE);
  });

  it("says so when the connection drops", async () => {
    globalThis.fetch = ((_url: string, init?: RequestInit) =>
      String(init?.body).includes("loginAPI")
        ? Promise.resolve(new Response(LOGIN))
        : Promise.reject(new Error("socket closed"))) as unknown as typeof fetch;
    expect(await mutate()).toContain(`socket closed; ${UNSURE}`);
  });

  it("does not say so when nothing was sent or CloudHealth refused it", async () => {
    const stub = serve(undefined, { status: 503, body: "" });
    const failed = await mutate();
    expect(failed).toContain("login failed (HTTP 503)");
    expect(failed).not.toContain(UNSURE);
    expect(calls(stub)).toHaveLength(0);
    serve({ status: 400, body: "bad" });
    const refused = await mutate();
    expect(refused).toContain("400");
    expect(refused).not.toContain(UNSURE);
  });
});

describe("a server that stops answering", () => {
  async function signalOf(run: (client: CloudhealthClient) => Promise<unknown>): Promise<boolean> {
    let last: AbortSignal | null | undefined;
    globalThis.fetch = ((_url: string, init?: RequestInit) => {
      last = init?.signal;
      return Promise.resolve(new Response(LOGIN));
    }) as unknown as typeof fetch;
    await configured(() => run(cloudhealthClient({ now: () => 0 })));
    return last instanceof AbortSignal;
  }

  it("fails a read but does not cut a change off halfway", async () => {
    expect(await signalOf((c) => c.get("/x"))).toBe(true);
    expect(await signalOf((c) => c.query(QUERY))).toBe(true);
    expect(await signalOf((c) => c.mutate(QUERY))).toBe(false);
  });
});

describe("withQuery", () => {
  it("refuses a URL longer than CloudHealth takes", () => {
    const params = (n: number) => new URLSearchParams({ a: "x".repeat(n) });
    expect(withQuery("/p", params(10))).toBe(`/p?a=${"x".repeat(10)}`);
    expect(() => withQuery("/p", params(4000))).toThrow("the query is too long for CloudHealth");
  });
});
