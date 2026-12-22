/** The read and write tool registrars. */

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { WriteToolConfig, WriteToolRegistrar } from "./consent-kit.ts";
import type { HttpJsonBodyResponse, McpListResult, ZodObjectSchema } from "./mcp-tool-kit.ts";
import {
  makeRestToolRegistrar,
  makeRestWriteToolRegistrar,
  type RestToolRegistrar,
} from "./rest-tool-kit.ts";

// ---------------------------------------------------------------------------
// globalThis.fetch stub helpers
// ---------------------------------------------------------------------------

export let originalFetch: typeof globalThis.fetch;

beforeEach(() => {
  originalFetch = globalThis.fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

// ---------------------------------------------------------------------------
// makeRestToolRegistrar — the standard-tool body factory
// ---------------------------------------------------------------------------

type CapturedTool = {
  name: string;
  description: string;
  handler: (args: unknown) => Promise<McpListResult>;
};

/** A registrar that records what was registered so we can drive the wrapped handler. */
function makeCapturingRegistrar(sink: CapturedTool[]): RestToolRegistrar {
  return (name, description, _schema, handler) => {
    sink.push({
      name,
      description,
      handler: handler as (args: unknown) => Promise<McpListResult>,
    });
  };
}

/** A no-validation schema — the helper only forwards it to the registrar. */
function passthroughSchema<T>(): ZodObjectSchema<T> {
  return {
    shape: {},
    safeParse: (args: unknown) => ({ success: true, data: args as T }),
  };
}

type FetchCall = { token: string; pathOrUrl: string; init: RequestInit | undefined };

describe("makeRestToolRegistrar", () => {
  const TOKEN_ENV = "TEST_REST_KIT_TOKEN";

  afterEach(() => {
    delete process.env[TOKEN_ENV];
  });

  it("standard tool: reads the token env, fetches buildPath, wraps the ok json", async () => {
    process.env[TOKEN_ENV] = "secret-tok";
    const tools: CapturedTool[] = [];
    const calls: FetchCall[] = [];
    const fetch = async (
      token: string,
      pathOrUrl: string,
      init?: RequestInit,
    ): Promise<HttpJsonBodyResponse> => {
      calls.push({ token, pathOrUrl, init });
      return { ok: true, status: 200, json: { id: 7 }, text: '{"id":7}' };
    };
    const register = makeRestToolRegistrar({
      registrar: makeCapturingRegistrar(tools),
      tokenEnv: TOKEN_ENV,
      serviceLabel: "Svc",
      fetch,
    });

    register(
      "svc_get",
      "Get a thing.",
      passthroughSchema<{ id: number }>(),
      (a) => `/things/${String(a.id)}`,
    );

    const tool = tools[0];
    expect(tool).toBeDefined();
    expect(tool?.name).toBe("svc_get");
    expect(tool?.description).toBe("Get a thing.");

    const res = await tool?.handler({ id: 7 });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.token).toBe("secret-tok");
    expect(calls[0]?.pathOrUrl).toBe("/things/7");
    expect(calls[0]?.init).toBeUndefined();
    expect(res).toEqual({ content: [{ type: "text", text: JSON.stringify({ id: 7 }, null, 2) }] });
  });

  it("passes buildInit (method/body) through to the fetcher", async () => {
    process.env[TOKEN_ENV] = "tok";
    const tools: CapturedTool[] = [];
    const calls: FetchCall[] = [];
    const fetch = async (
      token: string,
      pathOrUrl: string,
      init?: RequestInit,
    ): Promise<HttpJsonBodyResponse> => {
      calls.push({ token, pathOrUrl, init });
      return { ok: true, status: 200, json: {}, text: "{}" };
    };
    const register = makeRestToolRegistrar({
      registrar: makeCapturingRegistrar(tools),
      tokenEnv: TOKEN_ENV,
      serviceLabel: "Svc",
      fetch,
    });

    register(
      "svc_post",
      "Post a thing.",
      passthroughSchema<{ name: string }>(),
      () => "/things",
      (a) => ({ method: "POST", body: JSON.stringify({ name: a.name }) }),
    );

    await tools[0]?.handler({ name: "x" });
    expect(calls[0]?.init?.method).toBe("POST");
    expect(calls[0]?.init?.body).toBe(JSON.stringify({ name: "x" }));
  });

  it("applies snippetMax to the error message on a non-ok response", async () => {
    process.env[TOKEN_ENV] = "tok";
    const tools: CapturedTool[] = [];
    const fetch = async (): Promise<HttpJsonBodyResponse> => ({
      ok: false,
      status: 500,
      json: null,
      text: "ABCDEFGHIJ",
    });
    const register = makeRestToolRegistrar({
      registrar: makeCapturingRegistrar(tools),
      tokenEnv: TOKEN_ENV,
      serviceLabel: "Svc",
      fetch,
      snippetMax: 3,
    });

    register("svc_err", "Errors.", passthroughSchema<Record<string, never>>(), () => "/boom");

    const tool = tools[0];
    expect(tool).toBeDefined();
    await expect(tool?.handler({})).rejects.toThrow("Svc 500: ABC");
  });

  it("omitting snippetMax falls back to mcpJsonResultIfOk's 300-char default", async () => {
    process.env[TOKEN_ENV] = "tok";
    const tools: CapturedTool[] = [];
    const fetch = async (): Promise<HttpJsonBodyResponse> => ({
      ok: false,
      status: 502,
      json: null,
      text: "x".repeat(350),
    });
    const register = makeRestToolRegistrar({
      registrar: makeCapturingRegistrar(tools),
      tokenEnv: TOKEN_ENV,
      serviceLabel: "Svc",
      fetch,
      // snippetMax intentionally omitted → must default to 300
    });

    register("svc_long", "Long error.", passthroughSchema<Record<string, never>>(), () => "/x");

    const tool = tools[0];
    expect(tool).toBeDefined();
    let message = "";
    try {
      await tool?.handler({});
    } catch (e) {
      message = e instanceof Error ? e.message : String(e);
    }
    // Truncated at 300, NOT the full 350-char body — pins the default.
    expect(message).toBe(`Svc 502: ${"x".repeat(300)}`);
  });

  it("throws when the token env is unset (requireProcessEnv fail-closed)", async () => {
    const tools: CapturedTool[] = [];
    let fetchCalled = false;
    const fetch = async (): Promise<HttpJsonBodyResponse> => {
      fetchCalled = true;
      return { ok: true, status: 200, json: {}, text: "{}" };
    };
    const register = makeRestToolRegistrar({
      registrar: makeCapturingRegistrar(tools),
      tokenEnv: TOKEN_ENV,
      serviceLabel: "Svc",
      fetch,
    });

    register("svc_get", "Get.", passthroughSchema<Record<string, never>>(), () => "/x");

    const tool = tools[0];
    expect(tool).toBeDefined();
    await expect(tool?.handler({})).rejects.toThrow(`${TOKEN_ENV} is not set`);
    // Fail-closed: the credential-bearing fetch must NOT be reached when the env is missing.
    expect(fetchCalled).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// makeRestWriteToolRegistrar — the same body, routed through the write registrar
// ---------------------------------------------------------------------------

type CapturedWriteTool = CapturedTool & { cfg: WriteToolConfig<unknown> };

/** The message a call rejected with — "" when it resolved instead. */
async function messageOf(call: Promise<unknown> | undefined): Promise<string> {
  try {
    await call;
    return "";
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/** A write registrar that records what was registered, config included. */
function makeCapturingWriteRegistrar(sink: CapturedWriteTool[]): WriteToolRegistrar {
  return (name, cfg, description, _schema, handler) => {
    sink.push({
      name,
      description,
      cfg: cfg as WriteToolConfig<unknown>,
      handler: handler as (args: unknown) => Promise<McpListResult>,
    });
  };
}

describe("makeRestWriteToolRegistrar", () => {
  const TOKEN_ENV = "TEST_REST_KIT_WRITE_TOKEN";

  afterEach(() => {
    delete process.env[TOKEN_ENV];
  });

  it("registers through the WRITE registrar, passing the write config through untouched", () => {
    const tools: CapturedWriteTool[] = [];
    const register = makeRestWriteToolRegistrar({
      registerWriteTool: makeCapturingWriteRegistrar(tools),
      tokenEnv: TOKEN_ENV,
      serviceLabel: "Svc",
      fetch: async () => ({ ok: true, status: 200, json: {}, text: "{}" }),
    });
    const cfg: WriteToolConfig<{ id: string }> = {
      mutates: "svc.thing.delete",
      recoverable: false,
      capturePreState: (p) => Promise.resolve({ id: p.id }),
      scopeTargetOf: (p) => ({ kind: "thing", value: p.id }),
    };

    register("svc_delete", cfg, "Delete a thing.", passthroughSchema<{ id: string }>(), () => "/x");

    expect(tools).toHaveLength(1);
    expect(tools[0]?.name).toBe("svc_delete");
    expect(tools[0]?.description).toBe("Delete a thing.");
    // The same object, not a copy: the consent kit reads mutates/recoverable/scopeTargetOf off it.
    expect(tools[0]?.cfg).toBe(cfg as WriteToolConfig<unknown>);
  });

  it("standard tool body: token env → fetch(buildPath, buildInit) → the ok json", async () => {
    process.env[TOKEN_ENV] = "write-tok";
    const tools: CapturedWriteTool[] = [];
    const calls: FetchCall[] = [];
    const register = makeRestWriteToolRegistrar({
      registerWriteTool: makeCapturingWriteRegistrar(tools),
      tokenEnv: TOKEN_ENV,
      serviceLabel: "Svc",
      fetch: async (token, pathOrUrl, init) => {
        calls.push({ token, pathOrUrl, init });
        return { ok: true, status: 200, json: { moved: true }, text: '{"moved":true}' };
      },
    });

    register(
      "svc_move",
      {
        mutates: "svc.thing.move",
        recoverable: true,
        scopeTargetOf: () => ({ kind: "k", value: "v" }),
      },
      "Move a thing.",
      passthroughSchema<{ id: string }>(),
      (a) => `/things/${a.id}`,
      () => ({ method: "PATCH", body: "{}" }),
    );

    const res = await tools[0]?.handler({ id: "a1" });
    expect(calls).toEqual([
      { token: "write-tok", pathOrUrl: "/things/a1", init: { method: "PATCH", body: "{}" } },
    ]);
    expect(res).toEqual({
      content: [{ type: "text", text: JSON.stringify({ moved: true }, null, 2) }],
    });
  });

  it("applies snippetMax, defaulting to mcpJsonResultIfOk's 300", async () => {
    process.env[TOKEN_ENV] = "tok";
    const failing = async (): Promise<HttpJsonBodyResponse> => ({
      ok: false,
      status: 409,
      json: null,
      text: "y".repeat(350),
    });
    const scoped = {
      mutates: "m",
      recoverable: true,
      scopeTargetOf: () => ({ kind: "k", value: "v" }),
    };

    const capped: CapturedWriteTool[] = [];
    makeRestWriteToolRegistrar({
      registerWriteTool: makeCapturingWriteRegistrar(capped),
      tokenEnv: TOKEN_ENV,
      serviceLabel: "Graph",
      fetch: failing,
      snippetMax: 200,
    })("t", scoped, "T.", passthroughSchema<Record<string, never>>(), () => "/x");
    // Exact, not toThrow's substring match: a 300-char snippet CONTAINS the 200-char one.
    expect(await messageOf(capped[0]?.handler({}))).toBe(`Graph 409: ${"y".repeat(200)}`);

    const defaulted: CapturedWriteTool[] = [];
    makeRestWriteToolRegistrar({
      registerWriteTool: makeCapturingWriteRegistrar(defaulted),
      tokenEnv: TOKEN_ENV,
      serviceLabel: "Graph",
      fetch: failing,
    })("t", scoped, "T.", passthroughSchema<Record<string, never>>(), () => "/x");
    expect(await messageOf(defaulted[0]?.handler({}))).toBe(`Graph 409: ${"y".repeat(300)}`);
  });

  it("refuses before fetching when the token env is unset", async () => {
    const tools: CapturedWriteTool[] = [];
    let fetchCalled = false;
    makeRestWriteToolRegistrar({
      registerWriteTool: makeCapturingWriteRegistrar(tools),
      tokenEnv: TOKEN_ENV,
      serviceLabel: "Svc",
      fetch: async () => {
        fetchCalled = true;
        return { ok: true, status: 200, json: {}, text: "{}" };
      },
    })(
      "t",
      { mutates: "m", recoverable: true, scopeTargetOf: () => ({ kind: "k", value: "v" }) },
      "T.",
      passthroughSchema<Record<string, never>>(),
      () => "/x",
    );
    await expect(tools[0]?.handler({})).rejects.toThrow(`${TOKEN_ENV} is not set`);
    expect(fetchCalled).toBe(false);
  });
});
