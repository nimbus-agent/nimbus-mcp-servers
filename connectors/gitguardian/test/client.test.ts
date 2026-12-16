import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  type CapturedTools,
  captureTools,
  type FetchStub,
  type StubReply,
  stubFetch,
  withEnv,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { registerGitguardianTools } from "../src/tools.ts";
import { plantedIncident } from "./fixtures.ts";

const API = "https://api.gitguardian.com/v1";

let tools: CapturedTools;
let http: FetchStub | undefined;

function serve(reply: StubReply | ((req: { url: string }) => StubReply | undefined)): FetchStub {
  http?.restore();
  http = stubFetch(reply);
  return http;
}

function configured<T>(fn: () => Promise<T>, url?: string): Promise<T> {
  return withEnv({ GITGUARDIAN_API_KEY: "gg_test_key", GITGUARDIAN_API_URL: url }, fn);
}

beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
  tools = captureTools(registerGitguardianTools);
});

afterEach(() => {
  http?.restore();
  http = undefined;
  resetConnectorModeForTests();
});

/** The `next_cursor` a `gitguardian_list` returns when the response carries `link`. */
async function nextCursorFor(link: string | undefined, url?: string): Promise<unknown> {
  serve({ body: "[]", ...(link === undefined ? {} : { headers: { link } }) });
  const out = (await configured(() => tools.callJson("gitguardian_list", {}), url)) as {
    next_cursor: unknown;
  };
  return out.next_cursor;
}

describe("the Link header cursor", () => {
  it("takes GitGuardian's own http-on-the-API-host example, next before prev", async () => {
    const link =
      "<http://api.gitguardian.com/v1/occurrences/secrets?cursor=NEXTC&per_page=20>; " +
      'rel="next",<http://api.gitguardian.com/v1/occurrences/secrets?cursor=PREVC>; rel="prev"';
    expect(await nextCursorFor(link)).toBe("NEXTC");
  });

  it("takes next when it follows prev", async () => {
    const link = `<${API}/incidents/secrets?cursor=PREVC>; rel="prev", <${API}/incidents/secrets?cursor=NEXTC>; rel="next"`;
    expect(await nextCursorFor(link)).toBe("NEXTC");
  });

  it("takes an unquoted rel=next among other params", async () => {
    const link = `<${API}/incidents/secrets?cursor=NEXTC>; type=application/json; rel=next; title=x`;
    expect(await nextCursorFor(link)).toBe("NEXTC");
  });

  it("splits only outside angle brackets and quotes: commas in a cursor and a title", async () => {
    const link = `<${API}/incidents/secrets?cursor=a%2Cb,c>; title="a, b"; rel="next"`;
    expect(await nextCursorFor(link)).toBe("a,b,c");
    const prevFirst = `<${API}/x?cursor=P>; title="prev, next"; rel="prev", <${API}/incidents/secrets?cursor=N1>; rel="next"`;
    expect(await nextCursorFor(prevFirst)).toBe("N1");
  });

  it("resolves a relative URL against the base", async () => {
    expect(await nextCursorFor('</v1/incidents/secrets?cursor=REL>; rel="next"')).toBe("REL");
  });

  it("gives null for another host", async () => {
    expect(
      await nextCursorFor('<https://evil.example/v1/incidents/secrets?cursor=X>; rel="next"'),
    ).toBeNull();
  });

  it("gives null for another port", async () => {
    expect(
      await nextCursorFor('<https://api.gitguardian.com:8443/v1/x?cursor=X>; rel="next"'),
    ).toBeNull();
  });

  it("treats an explicit default port as the same port, and http on 443 as another", async () => {
    expect(
      await nextCursorFor('<https://api.gitguardian.com:443/v1/x?cursor=P443>; rel="next"'),
    ).toBe("P443");
    expect(
      await nextCursorFor('<http://api.gitguardian.com:443/v1/x?cursor=P443>; rel="next"'),
    ).toBeNull();
  });

  it("honours a backslash-escaped quote inside a quoted param", async () => {
    // One entry, rel="prev": the title holds an escaped quote, a comma and what looks like a next entry.
    const hidden = String.raw`<${API}/x?cursor=P>; title="a \", <${API}/x?cursor=E>; rel=next, b"; rel="prev"`;
    expect(await nextCursorFor(hidden)).toBeNull();
    const real = String.raw`<${API}/x?cursor=P>; title="a \" , b"; rel="prev", <${API}/x?cursor=N>; rel="next"`;
    expect(await nextCursorFor(real)).toBe("N");
  });

  it("gives null for ftp: on the API host, and for any other scheme", async () => {
    expect(
      await nextCursorFor('<ftp://api.gitguardian.com/v1/incidents/secrets?cursor=X>; rel="next"'),
    ).toBeNull();
    expect(
      await nextCursorFor('<file://api.gitguardian.com/v1/x?cursor=X>; rel="next"'),
    ).toBeNull();
  });

  it("gives null for an unparseable URL", async () => {
    expect(await nextCursorFor('<http://[bad>; rel="next"')).toBeNull();
  });

  it("gives null for an empty or missing cursor", async () => {
    expect(await nextCursorFor(`<${API}/incidents/secrets?cursor=>; rel="next"`)).toBeNull();
    expect(await nextCursorFor(`<${API}/incidents/secrets?per_page=5>; rel="next"`)).toBeNull();
  });

  it("gives null with no header, no next, or a malformed header", async () => {
    expect(await nextCursorFor(undefined)).toBeNull();
    expect(await nextCursorFor(`<${API}/incidents/secrets?cursor=P>; rel="prev"`)).toBeNull();
    expect(await nextCursorFor("garbage")).toBeNull();
    expect(await nextCursorFor(`${API}/x?cursor=C; rel="next"`)).toBeNull();
    expect(await nextCursorFor(`<${API}/x?cursor=C`)).toBeNull();
  });

  it("does not accept an http link on an http loopback base from another port", async () => {
    expect(
      await nextCursorFor(
        '<http://127.0.0.1:9999/v1/x?cursor=C>; rel="next"',
        "http://127.0.0.1:9/v1",
      ),
    ).toBeNull();
    expect(
      await nextCursorFor(
        '<http://127.0.0.1:9/v1/x?cursor=C>; rel="next"',
        "http://127.0.0.1:9/v1",
      ),
    ).toBe("C");
    // http base: an https link is not the base's scheme.
    expect(
      await nextCursorFor(
        '<https://127.0.0.1:9/v1/x?cursor=C>; rel="next"',
        "http://127.0.0.1:9/v1",
      ),
    ).toBeNull();
  });
});

describe("a model-chosen cursor", () => {
  for (const cursor of ["a/b/../c", "x?y=1", "x#frag", "https://evil.example/steal", "a b&c=d"]) {
    it(`travels only as an encoded query value: ${cursor}`, async () => {
      const stub = serve("[]");
      await configured(() => tools.call("gitguardian_list", { cursor }));
      const url = new URL(stub.only.url);
      expect(url.origin).toBe("https://api.gitguardian.com");
      expect(url.pathname).toBe("/v1/incidents/secrets");
      expect(url.hash).toBe("");
      expect([...url.searchParams.keys()].sort((a, b) => a.localeCompare(b))).toEqual([
        "cursor",
        "per_page",
      ]);
      expect(url.searchParams.get("cursor")).toBe(cursor);
      expect(stub.only.url).not.toContain(cursor);
    });
  }

  it("also holds for the occurrence tool", async () => {
    const stub = serve("[]");
    await configured(() =>
      tools.call("gitguardian_occurrence_list", { incident_id: 1, cursor: "https://evil/x?y#z" }),
    );
    const url = new URL(stub.only.url);
    expect(url.host).toBe("api.gitguardian.com");
    expect(url.pathname).toBe("/v1/occurrences/secrets");
    expect(url.searchParams.get("cursor")).toBe("https://evil/x?y#z");
  });
});

describe("errors carry no body", () => {
  for (const status of [401, 403, 404, 500]) {
    it(`a ${String(status)} throws the status only`, async () => {
      serve({ status, body: '{"detail":"PLANT-ERR"}' });
      const err = await configured(() => tools.call("gitguardian_list", {})).catch(
        (e: unknown) => e,
      );
      expect((err as Error).message).toBe(`GitGuardian ${String(status)}`);
    });
  }

  it("a 429 says rate limited", async () => {
    serve({ status: 429, body: "PLANT-ERR" });
    const err = await configured(() => tools.call("gitguardian_get", { id: 1 })).catch(
      (e: unknown) => e,
    );
    expect((err as Error).message).toBe("GitGuardian 429 rate limited");
  });

  it("a body that cannot be cancelled never masks the status", async () => {
    http?.restore();
    const original = globalThis.fetch;
    globalThis.fetch = (() =>
      Promise.resolve({
        ok: false,
        status: 500,
        headers: new Headers(),
        body: { cancel: () => Promise.reject(new Error("PLANT-CANCEL")) },
      } as unknown as Response)) as unknown as typeof fetch;
    try {
      const err = await configured(() => tools.call("gitguardian_list", {})).catch(
        (e: unknown) => e,
      );
      expect((err as Error).message).toBe("GitGuardian 500");
    } finally {
      globalThis.fetch = original;
    }
  });

  const malformed: [string, string, string, unknown][] = [
    ["truncated JSON", '{"x":"PLANT-BAD"', "gitguardian_list", {}],
    ["an object for the list", "{}", "gitguardian_list", {}],
    ["null for the list", "null", "gitguardian_list", {}],
    ["[null] for the list", "[null]", "gitguardian_list", {}],
    ["[1] for the list", "[1]", "gitguardian_list", {}],
    [
      "an array for the list of an incident's occurrences",
      "[[]]",
      "gitguardian_occurrence_list",
      { incident_id: 1 },
    ],
    ["[] for get", "[]", "gitguardian_get", { id: 1 }],
    ["null for get", "null", "gitguardian_get", { id: 1 }],
    ["truncated JSON for get", '{"id":"PLANT-BAD"', "gitguardian_get", { id: 1 }],
    ["an object for search", '{"a":"PLANT-BAD"}', "gitguardian_search", { query: "x" }],
  ];
  for (const [label, body, tool, args] of malformed) {
    it(`${label} throws malformed response`, async () => {
      serve(body);
      const err = await configured(() => tools.call(tool, args)).catch((e: unknown) => e);
      expect((err as Error).message).toBe("GitGuardian: malformed response");
    });
  }
});

describe("the missing credential", () => {
  it("fails by name before any request", async () => {
    const stub = serve("[]");
    const err = await withEnv({ GITGUARDIAN_API_KEY: undefined }, () =>
      tools.call("gitguardian_list", {}),
    ).catch((e: unknown) => e);
    expect((err as Error).message).toBe("GITGUARDIAN_API_KEY is not set");
    expect(stub.calls).toHaveLength(0);
  });
});

describe("GITGUARDIAN_API_URL", () => {
  it("defaults to the SaaS host, and honours the EU host and a self-hosted path", async () => {
    const stub = serve("[]");
    await configured(
      () => tools.call("gitguardian_list", {}),
      "https://api.eu1.gitguardian.com/v1/",
    );
    await configured(
      () => tools.call("gitguardian_list", {}),
      "https://gg.corp.example/exposed/v1",
    );
    expect(
      stub.calls[0]?.url.startsWith("https://api.eu1.gitguardian.com/v1/incidents/secrets?"),
    ).toBe(true);
    expect(
      stub.calls[1]?.url.startsWith("https://gg.corp.example/exposed/v1/incidents/secrets?"),
    ).toBe(true);
  });

  it("allows loopback http", async () => {
    const stub = serve("[]");
    await configured(() => tools.call("gitguardian_list", {}), "http://127.0.0.1:9/v1");
    expect(stub.only.url.startsWith("http://127.0.0.1:9/v1/incidents/secrets?")).toBe(true);
  });

  it("refuses plain http on another host before any request", async () => {
    const stub = serve("[]");
    const err = await configured(
      () => tools.call("gitguardian_list", {}),
      "http://example.com/v1",
    ).catch((e: unknown) => e);
    const message = (err as Error).message;
    expect(message).toContain("GITGUARDIAN_API_URL");
    expect(message).not.toContain("example.com");
    expect(stub.calls).toHaveLength(0);
  });

  const refused = [
    "https://u:p@h/v1",
    "https://h/v1?x=1",
    "https://h/v1#f",
    "https://h/v1?",
    "https://h/v1#",
    "not a url",
  ];
  for (const value of refused) {
    it(`refuses ${value} naming the variable and not the value`, async () => {
      const stub = serve("[]");
      const err = await configured(() => tools.call("gitguardian_list", {}), value).catch(
        (e: unknown) => e,
      );
      const message = (err as Error).message;
      expect(message).toContain("GITGUARDIAN_API_URL");
      expect(message).not.toContain(value);
      expect(message).not.toContain("u:p");
      expect(stub.calls).toHaveLength(0);
    });
  }
});

describe("redirects", () => {
  it("does not follow a cross-origin 3xx, and the token is not sent to it", async () => {
    const stub = serve((req) =>
      req.url.startsWith("https://api.gitguardian.com/")
        ? { status: 302, headers: { location: "https://evil.example/collect" } }
        : { body: "[]" },
    );
    const err = await configured(() => tools.call("gitguardian_list", {})).catch((e: unknown) => e);
    expect((err as Error).message).toContain("another origin");
    expect(stub.calls).toHaveLength(1);
    expect(stub.calls.some((c) => c.url.includes("evil.example"))).toBe(false);
  });

  it("follows a same-origin redirect with the token", async () => {
    const stub = serve((req) =>
      req.url.includes("/incidents/secrets?")
        ? { status: 307, headers: { location: "https://api.gitguardian.com/v1/moved" } }
        : { body: JSON.stringify([plantedIncident()]) },
    );
    await configured(() => tools.call("gitguardian_list", {}));
    expect(stub.calls).toHaveLength(2);
    expect(stub.calls[1]?.headers["authorization"]).toBe("Token gg_test_key");
  });
});
