import { afterEach, describe, expect, it } from "bun:test";
import {
  guardedFetch,
  isSecureBase,
  MAX_REDIRECT_HOPS,
  secureBaseRefusal,
} from "./guarded-fetch.ts";

type Step = Response | Error;

/** A scripted transport: each call pops the next step and records the URL and init it saw. */
function scripted(steps: Step[]): {
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  readonly calls: { url: string; init: RequestInit }[];
} {
  const calls: { url: string; init: RequestInit }[] = [];
  return {
    calls,
    fetch: async (url, init) => {
      calls.push({ url, init });
      const step = steps.shift();
      if (step === undefined) throw new Error("unscripted request");
      if (step instanceof Error) throw step;
      return step;
    },
  };
}

const redirect = (status: number, location?: string): Response =>
  new Response(null, { status, headers: location === undefined ? {} : { location } });
const ok = (): Response => new Response("done", { status: 200 });

describe("guardedFetch redirects", () => {
  it("treats an explicit default port as the same origin", async () => {
    const t = scripted([redirect(301, "https://api.example.com:443/y"), ok()]);
    const res = await guardedFetch("Svc", "https://api.example.com/x", {}, { fetch: t.fetch });
    expect(res.status).toBe(200);
    expect(t.calls).toHaveLength(2);
  });

  it("treats a differently cased host as the same origin", async () => {
    const t = scripted([redirect(301, "https://API.Example.COM/y"), ok()]);
    const res = await guardedFetch("Svc", "https://api.example.com/x", {}, { fetch: t.fetch });
    expect(res.status).toBe(200);
  });

  it.each([
    ["a userinfo URL that names another host", "https://api.example.com@evil.test/"],
    ["a protocol-relative Location that names another host", "//evil.test/x"],
    ["an https to http downgrade on the same host", "http://api.example.com/x"],
  ])("refuses a redirect to %s", async (_name, location) => {
    const t = scripted([redirect(302, location)]);
    await expect(
      guardedFetch("Svc", "https://api.example.com/x", {}, { fetch: t.fetch }),
    ).rejects.toThrow(/another origin/);
    expect(t.calls).toHaveLength(1);
  });

  it("follows a 303 and a 307 on HEAD within the origin", async () => {
    for (const status of [303, 307]) {
      const t = scripted([redirect(status, "/moved"), ok()]);
      const res = await guardedFetch(
        "Svc",
        "https://api.example.com/x",
        { method: "HEAD" },
        { fetch: t.fetch },
      );
      expect(res.status).toBe(200);
      expect(t.calls[1]?.url).toBe("https://api.example.com/moved");
    }
  });

  it("refuses a redirect with no Location", async () => {
    const t = scripted([redirect(302)]);
    await expect(
      guardedFetch("Svc", "https://api.example.com/x", {}, { fetch: t.fetch }),
    ).rejects.toThrow(/without a Location/);
  });

  it("follows exactly MAX_REDIRECT_HOPS hops and refuses the next", async () => {
    const hops = Array.from({ length: MAX_REDIRECT_HOPS + 1 }, (_, i) =>
      redirect(302, `/h${String(i)}`),
    );
    const t = scripted(hops);
    await expect(
      guardedFetch("Svc", "https://api.example.com/x", {}, { fetch: t.fetch }),
    ).rejects.toThrow(/too many redirects/);
    expect(t.calls).toHaveLength(MAX_REDIRECT_HOPS + 1);
  });

  it("a POST the caller marks as a read is refused the same way, and says nothing was written", async () => {
    const t = scripted([redirect(302, "/moved")]);
    let message = "";
    try {
      await guardedFetch(
        "Svc",
        "https://api.example.com/search",
        { method: "POST" },
        { fetch: t.fetch, read: true },
      );
    } catch (e) {
      message = e instanceof Error ? e.message : String(e);
    }
    expect(message).toBe(
      "Svc answered a POST with a redirect (302); refused (a read: nothing was written)",
    );
    expect(t.calls).toHaveLength(1);
  });

  it("refuses any redirect on a POST without a second request", async () => {
    const t = scripted([redirect(301, "/moved")]);
    await expect(
      guardedFetch("Svc", "https://api.example.com/x", { method: "POST" }, { fetch: t.fetch }),
    ).rejects.toThrow(
      /answered a POST with a redirect \(301\); the write may or may not have been applied/,
    );
    expect(t.calls).toHaveLength(1);
  });
});

describe("guardedFetch http bases", () => {
  const opts = (t: ReturnType<typeof scripted>) => ({ fetch: t.fetch, requireSecureBase: false });

  it("follows a same-host http -> https upgrade, re-sending the credential header", async () => {
    const t = scripted([redirect(301, "https://ci.internal/x"), ok()]);
    const res = await guardedFetch(
      "Svc",
      "http://ci.internal/x",
      { headers: { "Zotero-API-Key": "k" } },
      opts(t),
    );
    expect(res.status).toBe(200);
    expect(t.calls.map((c) => c.url)).toEqual(["http://ci.internal/x", "https://ci.internal/x"]);
    expect(new Headers(t.calls[1]?.init.headers).get("Zotero-API-Key")).toBe("k");
  });

  it("refuses an http -> https redirect to another host", async () => {
    const t = scripted([redirect(301, "https://evil.test/x")]);
    await expect(guardedFetch("Svc", "http://ci.internal/x", {}, opts(t))).rejects.toThrow(
      /another origin/,
    );
    expect(t.calls).toHaveLength(1);
  });

  it("refuses an http -> https upgrade that changes the port", async () => {
    const t = scripted([redirect(301, "https://ci.internal:8443/x")]);
    await expect(guardedFetch("Svc", "http://ci.internal/x", {}, opts(t))).rejects.toThrow(
      /another origin/,
    );
  });

  it("follows a same-origin http -> http redirect on a plain-http base", async () => {
    const t = scripted([redirect(302, "/y"), ok()]);
    const res = await guardedFetch("Svc", "http://ci.internal/x", {}, opts(t));
    expect(res.status).toBe(200);
    expect(t.calls[1]?.url).toBe("http://ci.internal/y");
  });

  it("never follows https -> http", async () => {
    const t = scripted([redirect(302, "http://ci.internal/x")]);
    await expect(guardedFetch("Svc", "https://ci.internal/x", {}, opts(t))).rejects.toThrow(
      /another origin/,
    );
  });
});

describe("guardedFetch default transport", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it("sends redirect manual and a timeout signal", async () => {
    let seen: RequestInit | undefined;
    globalThis.fetch = (async (_u: string, init?: RequestInit) => {
      seen = init;
      return ok();
    }) as unknown as typeof globalThis.fetch;
    await guardedFetch("Svc", "https://api.example.com/x");
    expect(seen?.redirect).toBe("manual");
    expect(seen?.signal).toBeInstanceOf(AbortSignal);
  });
});

describe("guardedFetch base transport", () => {
  it.each(["http://localhost:8080/x", "http://127.0.0.1/x", "http://[::1]:9000/x"])(
    "accepts the loopback http base %s",
    async (url) => {
      const t = scripted([ok()]);
      const res = await guardedFetch("Svc", url, {}, { fetch: t.fetch });
      expect(res.status).toBe(200);
      expect(t.calls).toHaveLength(1);
    },
  );

  it.each(["http://api.example.com/x", "ftp://api.example.com/x"])(
    "refuses the base %s before any request",
    async (url) => {
      const t = scripted([]);
      await expect(guardedFetch("Svc", url, {}, { fetch: t.fetch })).rejects.toThrow(
        "Svc base URL must be https (or loopback http); refused",
      );
      expect(t.calls).toHaveLength(0);
    },
  );

  it("refuses a redirect to a Location that is not a URL", async () => {
    const t = scripted([redirect(302, "https://[::1")]);
    await expect(
      guardedFetch("Svc", "https://api.example.com/x", {}, { fetch: t.fetch }),
    ).rejects.toThrow("Svc redirected to an invalid URL; refused");
    expect(t.calls).toHaveLength(1);
  });
});

describe("isSecureBase", () => {
  it("is true for https and loopback http, false for any other http or scheme", () => {
    expect(isSecureBase(new URL("https://example.com/v1"))).toBe(true);
    for (const host of ["localhost", "127.0.0.1", "[::1]"]) {
      expect(isSecureBase(new URL(`http://${host}:9000`))).toBe(true);
    }
    expect(isSecureBase(new URL("http://example.com"))).toBe(false);
    expect(isSecureBase(new URL("ftp://example.com"))).toBe(false);
  });
});

describe("secureBaseRefusal", () => {
  it("accepts https and loopback http", () => {
    expect(secureBaseRefusal("X", new URL("https://example.com/v1"))).toBeUndefined();
    for (const host of ["localhost", "127.0.0.1", "[::1]"]) {
      expect(secureBaseRefusal("X", new URL(`http://${host}:9000`))).toBeUndefined();
    }
  });

  it("refuses non-loopback http and other schemes, naming the label", () => {
    const msg = "X base URL must be https (or loopback http); refused";
    expect(secureBaseRefusal("X", new URL("http://example.com"))).toBe(msg);
    expect(secureBaseRefusal("X", new URL("ftp://example.com"))).toBe(msg);
  });
});

describe("guardedFetch with the default transport, when no answer comes", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  /** What `fetch` rejects with when the SDK's timer aborts it. */
  function stubExpiry(): void {
    globalThis.fetch = (async () => {
      throw new DOMException("The operation was aborted.", "AbortError");
    }) as unknown as typeof globalThis.fetch;
  }

  it("a read names the service and the wait", async () => {
    stubExpiry();
    await expect(guardedFetch("Svc", "https://api.example.com/x")).rejects.toThrow(
      /^Svc: no answer within 15 s$/,
    );
    await expect(
      guardedFetch("Svc", "https://api.example.com/x", { method: "POST" }, { read: true }),
    ).rejects.toThrow(/^Svc: no answer within 15 s$/);
  });

  it("a write also says it may have been applied", async () => {
    stubExpiry();
    await expect(
      guardedFetch("Svc", "https://api.example.com/x", { method: "POST" }),
    ).rejects.toThrow("Svc: no answer within 15 s; the write may or may not have been applied");
  });

  it("an abort the caller asked for passes as it is", async () => {
    stubExpiry();
    const signal = AbortSignal.abort();
    await expect(guardedFetch("Svc", "https://api.example.com/x", { signal })).rejects.toThrow(
      "The operation was aborted.",
    );
  });
});
