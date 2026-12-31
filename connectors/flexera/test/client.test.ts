import { afterEach, describe, expect, it, spyOn } from "bun:test";
import {
  type FetchStub,
  type StubReply,
  stubFetch,
  withEnv,
} from "../../../scripts/connector-tool-harness.ts";
import { type FlexeraClient, flexeraClient, orNotFound } from "../src/client.ts";
import {
  calls,
  configured,
  ENV,
  isLogin,
  LOGIN,
  LOGIN_URL,
  ONE,
  OPTIMA,
  ORG,
  REFRESH_TOKEN,
  TOKEN,
} from "./fixtures.ts";

const MINUTE = 60_000;
const UNSURE = "the change may have been applied, read it back before retrying";

let http: FetchStub | undefined;
const realFetch = globalThis.fetch;

function serve(reply: StubReply = '{"ok":1}', login: StubReply = LOGIN): FetchStub {
  http = stubFetch((req) => (isLogin(req) ? login : reply));
  return http;
}

const logins = (stub: FetchStub) => stub.calls.filter(isLogin);
const at = (now: () => number = () => 0) => flexeraClient({ now });
const read = (client: FlexeraClient) => client.read({ service: "bill-analysis", path: "/x" });
const change = (client: FlexeraClient) =>
  client.write({ service: "finops-analytics", method: "PUT", path: "/budgets/1", body: { a: 1 } });
const messageOf = (run: Promise<unknown>) => run.then(() => "", String);

afterEach(() => {
  http?.restore();
  http = undefined;
  globalThis.fetch = realFetch;
});

describe("the login", () => {
  it("sends the refresh token only in the form body, only to the login host", async () => {
    const stub = serve();
    await configured(() => read(at()));
    const login = logins(stub)[0];
    expect(login?.url).toBe(LOGIN_URL);
    expect(login?.method).toBe("POST");
    expect(login?.headers["content-type"]).toBe("application/x-www-form-urlencoded");
    expect(login?.body).toBe(`grant_type=refresh_token&refresh_token=${REFRESH_TOKEN}`);
    const [sent] = calls(stub);
    expect(sent?.headers["authorization"]).toBe(`Bearer ${TOKEN}`);
    expect(JSON.stringify(sent)).not.toContain(REFRESH_TOKEN);
  });

  it("is made once until a minute before the token ends, and once for calls made together", async () => {
    const stub = serve(undefined, JSON.stringify({ access_token: TOKEN, expires_in: "600" }));
    let now = 0;
    const client = at(() => now);
    await configured(async () => {
      await Promise.all([read(client), read(client)]);
      now = 9 * MINUTE - 1;
      await read(client);
      expect(logins(stub)).toHaveLength(1);
      now = 9 * MINUTE;
      await read(client);
    });
    expect(logins(stub)).toHaveLength(2);
  });

  it.each([undefined, "soon", -5])("takes a token for an hour when expires_in is %p", async (e) => {
    const stub = serve(undefined, JSON.stringify({ access_token: TOKEN, expires_in: e }));
    let now = 0;
    const client = at(() => now);
    await configured(async () => {
      await read(client);
      now = 58 * MINUTE;
      await read(client);
      expect(logins(stub)).toHaveLength(1);
      now = 59 * MINUTE;
      await read(client);
    });
    expect(logins(stub)).toHaveLength(2);
  });

  it("is made again for another token or region", async () => {
    const stub = serve();
    const client = at();
    await configured(() => read(client));
    await withEnv({ ...ENV, FLEXERA_REFRESH_TOKEN: "other" }, () => read(client));
    await withEnv({ ...ENV, FLEXERA_REFRESH_TOKEN: "other", FLEXERA_REGION: "eu" }, () =>
      read(client),
    );
    expect(logins(stub).map((c) => c.url)).toEqual([
      LOGIN_URL,
      LOGIN_URL,
      "https://login.flexera.eu/oidc/token",
    ]);
  });

  it.each<[string, StubReply, string]>([
    ["an HTTP error", { status: 400, body: `bad ${REFRESH_TOKEN}` }, "login failed (HTTP 400)"],
    ["a page", `<p>${REFRESH_TOKEN}</p>`, "login reply held no access token"],
    ["no token", `{"error":"${REFRESH_TOKEN}"}`, "login reply held no access token"],
    ["a redirect", { status: 302, headers: { location: "https://evil.test" } }, "login failed"],
  ])("never quotes the reply of a failed one: %s", async (_name, login, message) => {
    const stub = serve(undefined, login);
    const failed = await messageOf(configured(() => read(at())));
    expect(failed).toContain(message);
    expect(failed).toContain("FLEXERA_REFRESH_TOKEN");
    expect(failed).not.toContain(REFRESH_TOKEN);
    expect(stub.calls).toHaveLength(1);
  });

  it("is made again after a 401, and after a failed login", async () => {
    let status = 401;
    let login: StubReply = LOGIN;
    http = stubFetch((req) => (isLogin(req) ? login : { status, body: "{}" }));
    const client = at();
    await configured(async () => {
      await expect(read(client)).rejects.toThrow("Flexera 401");
      login = { status: 503 };
      await expect(read(client)).rejects.toThrow("login failed (HTTP 503)");
      login = LOGIN;
      status = 200;
      await read(client);
    });
    expect(logins(http)).toHaveLength(3);
  });
});

describe("the configuration", () => {
  it.each(["FLEXERA_REFRESH_TOKEN", "FLEXERA_ORG_ID"])("asks for nothing without %s", async (v) => {
    const stub = serve();
    await withEnv({ ...ENV, [v]: undefined }, () =>
      expect(read(at())).rejects.toThrow(`${v} is not set`),
    );
    expect(stub.calls).toHaveLength(0);
  });

  it.each([
    [{ FLEXERA_REGION: "evil.test" }, "FLEXERA_REGION must be us, eu or au"],
    [{ FLEXERA_ORG_ID: "1/../2" }, "FLEXERA_ORG_ID must be"],
  ])("refuses %p before any request", async (env, message) => {
    const stub = serve();
    await withEnv({ ...ENV, ...env }, () => expect(read(at())).rejects.toThrow(message));
    expect(stub.calls).toHaveLength(0);
  });

  it.each([
    ["us", OPTIMA, ONE],
    ["eu", "https://api.optima-eu.flexeraeng.com", "https://api.flexera.eu"],
    ["au", "https://api.optima-apac.flexeraeng.com", "https://api.flexera.au"],
  ])("sends region %s to its own hosts", async (region, optima, one) => {
    const stub = serve();
    await withEnv({ ...ENV, FLEXERA_REGION: region }, async () => {
      await read(at());
      await change(at());
    });
    expect(calls(stub).map((c) => c.url)).toEqual([
      `${optima}/bill-analysis/orgs/${ORG}/x`,
      `${one}/finops-analytics/v1/orgs/${ORG}/budgets/1`,
    ]);
  });
});

describe("a read", () => {
  it("is a GET, or a POST with a body, with the API version", async () => {
    const stub = serve({ status: 202, body: '{"rows":[]}' });
    await configured(async () => {
      const client = at();
      await client.read({ service: "bill-analysis", path: "/a", version: "0.1" });
      expect(
        await client.read({ service: "bill-analysis", path: "/b", body: { limit: 1 } }),
      ).toEqual({ status: 202, data: { rows: [] } });
    });
    expect(calls(stub).map((c) => [c.method, c.headers["api-version"], c.body])).toEqual([
      ["GET", "0.1", undefined],
      ["POST", "1.0", '{"limit":1}'],
    ]);
  });

  it("gives the status and the start of the reply when it fails", async () => {
    serve({ status: 500, body: `down ${"x".repeat(1000)}` });
    const failed = await messageOf(configured(() => read(at())));
    expect(failed).toContain("Flexera 500: down x");
    expect(failed.length).toBeLessThan(500);
    expect(failed).not.toContain(UNSURE);
  });

  it("never repeats the access token a failed reply echoes", async () => {
    serve({ status: 400, body: `${"x".repeat(380)} Bearer ${TOKEN} and ${TOKEN}` });
    const failed = await messageOf(configured(() => read(at())));
    expect(failed).toContain("Flexera 400");
    expect(failed).toContain("[redact");
    expect(failed).not.toContain(TOKEN.slice(0, 3));
  });

  it("is an error when the reply is not JSON", async () => {
    serve("<p>hello</p>");
    await configured(() => expect(read(at())).rejects.toThrow("Flexera's reply is not JSON"));
  });

  it("says that a refused redirect of a POST wrote nothing", async () => {
    const stub = serve({ status: 307, headers: { location: `${OPTIMA}/y` } });
    const post = () => at().read({ service: "bill-analysis", path: "/b", body: {} });
    await configured(() => expect(post()).rejects.toThrow("nothing was written"));
    expect(calls(stub)).toHaveLength(1);
  });
});

describe("a change", () => {
  it("takes an empty reply as done", async () => {
    const stub = serve({ status: 200, body: "" });
    expect(await configured(() => change(at()))).toEqual({ status: 200, data: undefined });
    expect(calls(stub)[0]).toMatchObject({ method: "PUT", body: '{"a":1}' });
  });

  it.each<[string, StubReply]>([
    ["a gateway timeout", { status: 504, body: "timeout" }],
    ["a redirect", { status: 307, headers: { location: `${ONE}/y` } }],
  ])("says its outcome is unknown after %s", async (_name, reply) => {
    const stub = serve(reply);
    expect(await messageOf(configured(() => change(at())))).toContain(UNSURE);
    expect(calls(stub)).toHaveLength(1);
  });

  it("says so when the connection drops", async () => {
    globalThis.fetch = ((url: string) =>
      url === LOGIN_URL
        ? Promise.resolve(new Response(LOGIN))
        : Promise.reject(new Error("socket closed"))) as unknown as typeof fetch;
    expect(await messageOf(configured(() => change(at())))).toContain(`socket closed; ${UNSURE}`);
  });

  it("does not say so when nothing was sent or Flexera refused it", async () => {
    const stub = serve(undefined, { status: 503, body: "" });
    expect(await messageOf(configured(() => change(at())))).not.toContain(UNSURE);
    expect(calls(stub)).toHaveLength(0);
    serve({ status: 409, body: "conflict" });
    const refused = await messageOf(configured(() => change(at())));
    expect(refused).toContain("Flexera 409: conflict");
    expect(refused).not.toContain(UNSURE);
  });

  it("is never cut off, though a read is", async () => {
    let signal: AbortSignal | null | undefined;
    globalThis.fetch = ((_url: string, init?: RequestInit) => {
      signal = init?.signal;
      return Promise.resolve(new Response(LOGIN));
    }) as unknown as typeof fetch;
    await configured(() => read(at()));
    expect(signal).toBeInstanceOf(AbortSignal);
    await configured(() => change(at()));
    expect(signal ?? undefined).toBeUndefined();
  });
});

describe("a reply whose body never ends", () => {
  it.each([
    ["a login", LOGIN_URL, 15_000, "login failed"],
    ["a read", `${OPTIMA}/bill-analysis/orgs/${ORG}/x`, 60_000, "timed out"],
  ])(
    "does not outlast the limit of %s",
    async (_name, stalled, limit, message) => {
      // The limits are minutes long together, so each one ends when the test says so.
      const limits = new Map<number, AbortController>();
      const timeout = spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
        const controller = new AbortController();
        limits.set(ms, controller);
        return controller.signal;
      });
      globalThis.fetch = ((url: string, init?: RequestInit) => {
        if (url !== stalled) return Promise.resolve(new Response(LOGIN));
        // The headers are here; the body stops until the request is given up.
        const body = new ReadableStream({
          start: (stream) =>
            init?.signal?.addEventListener("abort", () => stream.error(new Error("timed out"))),
        });
        setTimeout(() => limits.get(limit)?.abort(), 5);
        return Promise.resolve(new Response(body));
      }) as unknown as typeof fetch;
      try {
        expect(await messageOf(configured(() => read(at())))).toContain(message);
      } finally {
        timeout.mockRestore();
      }
    },
    1000,
  );
});

describe("orNotFound", () => {
  it("rewords a 404 only", async () => {
    serve({ status: 404, body: "nope" });
    await configured(() =>
      expect(orNotFound(() => read(at()), "no Flexera budget 1")).rejects.toThrow(
        /^no Flexera budget 1$/,
      ),
    );
    serve({ status: 403, body: "nope" });
    await configured(() =>
      expect(orNotFound(() => read(at()), "missing")).rejects.toThrow("Flexera 403: nope"),
    );
  });
});
