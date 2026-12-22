import { beforeAll, describe, expect, test } from "bun:test";
import { GoogleApiError, type GoogleFetch, googleClient } from "../src/google-api.ts";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const KEY_PATH = "/secret/place/prod-key.json";
const EMAIL = "cost-bot@my-project.iam.gserviceaccount.com";

interface Call {
  readonly url: string;
  readonly init: RequestInit;
}

function fakeFetch(replies: Array<Response | (() => Response)>): {
  fetch: GoogleFetch;
  calls: Call[];
} {
  const calls: Call[] = [];
  const fetch: GoogleFetch = async (url, init) => {
    calls.push({ url, init });
    const next = replies.shift();
    if (next === undefined) throw new Error(`unexpected request to ${url}`);
    return typeof next === "function" ? next() : next;
  };
  return { fetch, calls };
}

const json = (body: unknown, status = 200, headers?: Record<string, string>) =>
  new Response(JSON.stringify(body), { status, headers });
const tokenReply = (token = "tok-1", expiresIn = 3600) =>
  json({ access_token: token, expires_in: expiresIn, token_type: "Bearer" });

async function caught(p: Promise<unknown>): Promise<Error> {
  try {
    await p;
  } catch (e) {
    return e as Error;
  }
  throw new Error("expected a throw");
}

function b64urlDecode(s: string): Uint8Array {
  const b64 = s.replaceAll("-", "+").replaceAll("_", "/");
  return Uint8Array.from(atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4)), (c) =>
    c.charCodeAt(0),
  );
}

let keyPair: CryptoKeyPair;
let pem = "";

beforeAll(async () => {
  keyPair = (await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const der = new Uint8Array(await crypto.subtle.exportKey("pkcs8", keyPair.privateKey));
  const b64 = btoa(String.fromCharCode(...der));
  const lines = b64.match(/.{1,64}/g) ?? [];
  pem = ["-----BEGIN PRIVATE KEY-----", ...lines, "-----END PRIVATE KEY-----", ""].join("\n");
});

const serviceAccount = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    type: "service_account",
    project_id: "my-project",
    private_key_id: "kid-1",
    private_key: pem,
    client_email: EMAIL,
    token_uri: TOKEN_URL,
    ...extra,
  });

const keyEnv = () => ({ GOOGLE_APPLICATION_CREDENTIALS: ` ${KEY_PATH} ` });

/** A client reading `file` as the key file, with a fixed clock. */
function withKey(file: string, replies: Array<Response | (() => Response)>, now = () => 1_000_000) {
  const f = fakeFetch(replies);
  const reads: string[] = [];
  const call = googleClient({
    fetch: f.fetch,
    env: keyEnv,
    now,
    readFile: async (p) => {
      reads.push(p);
      return file;
    },
    gcloudToken: async () => {
      throw new Error("gcloud must not be asked when a key file is set");
    },
  });
  return { call, calls: f.calls, reads };
}

describe("the service-account token", () => {
  test("is a signed RS256 JWT exchanged at the token URL, then sent as a bearer", async () => {
    const k = withKey(serviceAccount(), [tokenReply("tok-a"), json({ ok: 1 })]);
    const reply = await k.call("billingbudgets", "GET", "/v1/billingAccounts/x/budgets", {
      pageSize: "100",
    });
    expect(reply).toEqual({ status: 200, body: { ok: 1 } });
    expect(k.reads).toEqual([KEY_PATH]);
    const [tok, api] = k.calls;
    expect(tok?.url).toBe(TOKEN_URL);
    expect(tok?.init.redirect).toBe("manual");
    const form = new URLSearchParams(String(tok?.init.body));
    expect(form.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:jwt-bearer");
    const [h, c, sig] = (form.get("assertion") ?? "").split(".");
    expect(JSON.parse(new TextDecoder().decode(b64urlDecode(h ?? "")))).toEqual({
      alg: "RS256",
      typ: "JWT",
      kid: "kid-1",
    });
    expect(JSON.parse(new TextDecoder().decode(b64urlDecode(c ?? "")))).toEqual({
      iss: EMAIL,
      scope: "https://www.googleapis.com/auth/cloud-platform",
      aud: TOKEN_URL,
      iat: 1000,
      exp: 4600,
    });
    const ok = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      keyPair.publicKey,
      b64urlDecode(sig ?? ""),
      new TextEncoder().encode(`${h}.${c}`),
    );
    expect(ok).toBe(true);
    expect(api?.url).toBe(
      "https://billingbudgets.googleapis.com/v1/billingAccounts/x/budgets?pageSize=100",
    );
    expect(new Headers(api?.init.headers).get("authorization")).toBe("Bearer tok-a");
    expect(api?.init.redirect).toBe("manual");
  });

  // Claim sets one byte apart cover every base64 padding length; the signature always has some.
  test("signs unpadded base64url segments, whatever their length and characters", async () => {
    for (const email of ["a@x", "ab@x", "abc@x", "rôbot-é中@x", `${"a".repeat(2000)}@x`]) {
      const k = withKey(serviceAccount({ client_email: email }), [tokenReply(), json({})]);
      await k.call("recommender", "GET", "/v1/a", {});
      const form = new URLSearchParams(String(k.calls[0]?.init.body));
      const parts = (form.get("assertion") ?? "").split(".");
      expect(parts).toHaveLength(3);
      for (const part of parts) expect(part).toMatch(/^[A-Za-z0-9_-]+$/);
      const claims = JSON.parse(new TextDecoder().decode(b64urlDecode(parts[1] ?? "")));
      expect(claims.iss).toBe(email);
      const ok = await crypto.subtle.verify(
        "RSASSA-PKCS1-v1_5",
        keyPair.publicKey,
        b64urlDecode(parts[2] ?? ""),
        new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
      );
      expect(ok).toBe(true);
    }
  });

  test("is reused, refreshed 60 s before it expires, and dropped on a 401", async () => {
    let t = 1_000_000;
    const k = withKey(
      serviceAccount(),
      [
        tokenReply("a", 3600),
        json({}),
        json({}),
        tokenReply("b", 3600),
        json({}),
        json({}, 401),
        tokenReply("c", 3600),
        json({}),
      ],
      () => t,
    );
    await k.call("recommender", "GET", "/v1/x", {});
    t += 3_500_000;
    await k.call("recommender", "GET", "/v1/x", {});
    t += 50_000;
    await k.call("recommender", "GET", "/v1/x", {});
    expect(await caught(k.call("recommender", "GET", "/v1/x", {}))).toBeInstanceOf(GoogleApiError);
    await k.call("recommender", "GET", "/v1/x", {});
    const auth = k.calls
      .filter((c) => c.url !== TOKEN_URL)
      .map((c) => new Headers(c.init.headers).get("authorization"));
    expect(auth).toEqual(["Bearer a", "Bearer a", "Bearer b", "Bearer b", "Bearer c"]);
  });

  test("an authorized_user file (with no token_uri) refreshes with its refresh token", async () => {
    const k = withKey(
      JSON.stringify({
        type: "authorized_user",
        client_id: "cid",
        client_secret: "csecret",
        refresh_token: "rtok",
      }),
      [tokenReply("u"), json({})],
    );
    await k.call("bigquery", "GET", "/bigquery/v2/projects/p/datasets/d/tables/t", {});
    const form = new URLSearchParams(String(k.calls[0]?.init.body));
    expect(k.calls[0]?.url).toBe(TOKEN_URL);
    expect(Object.fromEntries(form)).toEqual({
      grant_type: "refresh_token",
      client_id: "cid",
      client_secret: "csecret",
      refresh_token: "rtok",
    });
  });

  test("a key file it cannot trust is refused before any request, quoting neither key nor path", async () => {
    const cases: Array<[string, string]> = [
      [serviceAccount({ token_uri: "https://evil.example/token" }), "token"],
      [serviceAccount({ universe_domain: "evil.example" }), "universe"],
      [JSON.stringify({ type: "external_account", audience: "x" }), "external_account"],
      [
        serviceAccount({
          private_key: "-----BEGIN RSA PRIVATE KEY-----\nAAAA\n-----END RSA PRIVATE KEY-----",
        }),
        "key",
      ],
      ["{not json", "key file"],
      ["x".repeat(65_537), "key file"],
    ];
    for (const [file, says] of cases) {
      const k = withKey(file, [tokenReply()]);
      const e = await caught(k.call("recommender", "GET", "/v1/x", {}));
      expect(e.message).toContain(says);
      expect(e.message).toContain("GOOGLE_APPLICATION_CREDENTIALS");
      expect(e.message).not.toContain(KEY_PATH);
      expect(e.message).not.toContain("BEGIN");
      expect(e.message).not.toContain("prod-key");
      expect(k.calls).toHaveLength(0);
    }
  });

  test("a file that cannot be read is reported without its path or the system's message", async () => {
    const call = googleClient({
      fetch: fakeFetch([]).fetch,
      env: keyEnv,
      readFile: async () => {
        throw new Error(`ENOENT: no such file or directory, open '${KEY_PATH}'`);
      },
    });
    const e = await caught(call("recommender", "GET", "/v1/x", {}));
    expect(e.message).toContain("GOOGLE_APPLICATION_CREDENTIALS");
    expect(e.message).not.toContain(KEY_PATH);
    expect(e.message).not.toContain("ENOENT");
    expect(e.cause).toBeUndefined();
  });

  test("a redirect from the token host is refused; a refused token quotes only a plain OAuth code", async () => {
    let k = withKey(serviceAccount(), [
      new Response("", { status: 302, headers: { location: "https://evil.example" } }),
    ]);
    expect((await caught(k.call("recommender", "GET", "/v1/x", {}))).message).toContain("redirect");
    k = withKey(serviceAccount(), [
      json({ error: "invalid_grant", error_description: "Invalid JWT Signature." }, 400),
    ]);
    const e = await caught(k.call("recommender", "GET", "/v1/x", {}));
    expect(e.message).toContain("invalid_grant");
    expect(e.message).not.toContain("Signature");
    k = withKey(serviceAccount(), [json({ error: "<script>" }, 400)]);
    expect((await caught(k.call("recommender", "GET", "/v1/x", {}))).message).not.toContain(
      "<script>",
    );
  });
});

describe("the gcloud fallback", () => {
  const gcloud = (reply: () => Promise<unknown>, replies: Response[], now = () => 1_000_000) => {
    const f = fakeFetch(replies);
    let asked = 0;
    const call = googleClient({
      fetch: f.fetch,
      env: () => ({}),
      now,
      tokenTimeoutMs: 20,
      gcloudToken: () => {
        asked += 1;
        return reply();
      },
    });
    return { call, calls: f.calls, asked: () => asked };
  };

  test("with no key file, gcloud's token is used, and a zoned expiry sets its lifetime", async () => {
    const g = gcloud(
      async () => ({ credential: { access_token: "g-tok", token_expiry: "1970-01-01T01:00:00Z" } }),
      [json({}), json({})],
    );
    await g.call("recommender", "GET", "/v1/x", {});
    await g.call("recommender", "GET", "/v1/x", {});
    expect(g.asked()).toBe(1);
    expect(new Headers(g.calls[0]?.init.headers).get("authorization")).toBe("Bearer g-tok");
  });

  test("an expiry without a zone is not trusted: the token serves one call", async () => {
    const g = gcloud(
      async () => ({ credential: { access_token: "g-tok", token_expiry: "1970-01-01T01:00:00" } }),
      [json({}), json({})],
    );
    await g.call("recommender", "GET", "/v1/x", {});
    await g.call("recommender", "GET", "/v1/x", {});
    expect(g.asked()).toBe(2);
  });

  test("a gcloud that never answers is abandoned; one with no token says to sign in", async () => {
    let g = gcloud(() => new Promise(() => {}), []);
    expect((await caught(g.call("recommender", "GET", "/v1/x", {}))).message).toContain(
      "did not answer",
    );
    g = gcloud(async () => ({}), []);
    expect((await caught(g.call("recommender", "GET", "/v1/x", {}))).message).toContain(
      "gcloud auth login",
    );
  });

  test("a failing gcloud's own message is kept", async () => {
    const g = gcloud(async () => {
      throw new Error("gcloud exited 1: ERROR: (gcloud.config.config-helper) reauth required");
    }, []);
    expect((await caught(g.call("recommender", "GET", "/v1/x", {}))).message).toContain(
      "reauth required",
    );
  });
});

describe("Google requests", () => {
  const client = (replies: Response[]) => {
    const f = fakeFetch(replies);
    return {
      call: googleClient({
        fetch: f.fetch,
        env: () => ({}),
        gcloudToken: async () => ({ credential: { access_token: "t" } }),
      }),
      calls: f.calls,
    };
  };

  test("a redirect is refused; an empty 2xx is body null; a JSON body is sent with its type", async () => {
    const { call, calls } = client([
      new Response("", { status: 307, headers: { location: "https://evil.example" } }),
      new Response("", { status: 200 }),
      json({ name: "b" }),
    ]);
    expect((await caught(call("billingbudgets", "GET", "/v1/a", {}))).message).toContain(
      "redirect",
    );
    expect(await call("billingbudgets", "DELETE", "/v1/a", {})).toEqual({
      status: 200,
      body: null,
    });
    await call("billingbudgets", "PATCH", "/v1/a", { updateMask: "amount" }, { amount: 1 });
    expect(calls.at(-1)?.init.body).toBe('{"amount":1}');
    expect(new Headers(calls.at(-1)?.init.headers).get("content-type")).toBe("application/json");
  });

  test("an error keeps the status, its reason and a bounded snippet; a 429 its retry-after", async () => {
    const { call } = client([
      json(
        {
          error: {
            code: 409,
            status: "ABORTED",
            message: "x".repeat(900),
            errors: [{ reason: "conflict" }],
          },
        },
        409,
      ),
      json({ error: { status: "RESOURCE_EXHAUSTED" } }, 429, { "retry-after": "12" }),
    ]);
    const e = (await caught(call("billingbudgets", "PATCH", "/v1/a", {}, {}))) as GoogleApiError;
    expect(e.status).toBe(409);
    expect(e.reason).toBe("conflict");
    expect(e.message.startsWith("Google billingbudgets PATCH /v1/a 409: ")).toBe(true);
    expect(e.message.length).toBeLessThan(500);
    const r = (await caught(call("billingbudgets", "GET", "/v1/a", {}))) as GoogleApiError;
    expect(r.reason).toBe("RESOURCE_EXHAUSTED");
    expect(r.retryAfterSeconds).toBe(12);
  });

  test("a path outside the service's prefix, or with //, ?, # or a dot segment, never reaches the network", async () => {
    const f = fakeFetch([]);
    const call = googleClient({ fetch: f.fetch, env: () => ({}), gcloudToken: async () => ({}) });
    for (const [service, path] of [
      ["billingbudgets", "/bigquery/v2/x"],
      ["bigquery", "/v1/x"],
      ["recommender", "/v1//evil.example/x"],
      ["recommender", "/v1/x?y=1"],
      ["recommender", "/v1/x#y"],
      ["recommender", "/v1/a/../../x"],
      ["recommender", "/v1/./x"],
      ["recommender", "v1/x"],
    ] as const) {
      expect((await caught(call(service, "GET", path, {}))).message).toContain("path");
    }
    expect(f.calls).toHaveLength(0);
  });

  test("a query value is encoded, so it cannot add a parameter", async () => {
    const { call, calls } = client([json({})]);
    await call("recommender", "GET", "/v1/x", {
      pageToken: "a&b=c",
      filter: "stateInfo.state = ACTIVE",
    });
    expect(calls[0]?.url).toBe(
      "https://recommender.googleapis.com/v1/x?pageToken=a%26b%3Dc&filter=stateInfo.state%20%3D%20ACTIVE",
    );
  });
});

describe("final review fixes", () => {
  test("I1: a percent-encoded dot segment never reaches the network", async () => {
    const f = fakeFetch([]);
    const call = googleClient({ fetch: f.fetch, env: () => ({}), gcloudToken: async () => ({}) });
    for (const path of ["/v1/projects/a/%2e%2e/%2E%2e/organizations/1", "/v1/a%2Fb"]) {
      expect((await caught(call("recommender", "GET", path, {}))).message).toContain("path");
    }
    expect(f.calls).toHaveLength(0);
  });
});
