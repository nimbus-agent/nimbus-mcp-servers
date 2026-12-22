/** Registration, the consent answer, and the empty-scope warning. */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import {
  cfgFor,
  gatewayServer,
  ok,
  registerAndGet,
  restoreKitEnvAfterEach,
  schema,
  serverWith,
} from "../scripts/consent-kit-fixtures.ts";
import { resetConnectorModeForTests, setConnectorMode } from "./connector-mode.ts";
import { createPrepareToolRegistrar, createWriteToolRegistrar } from "./consent-kit.ts";
import { createLayerServer } from "./layer-server.ts";

restoreKitEnvAfterEach();

describe("write tool registration", () => {
  beforeEach(() => {
    resetConnectorModeForTests();
  });
  afterEach(() => {
    resetConnectorModeForTests();
  });

  test("gateway mode registers the write tool — executor.ts is the gate there", () => {
    setConnectorMode("gateway");
    const srv = gatewayServer();
    const reg = createWriteToolRegistrar(srv, {
      connector: "github",
      scopeEnv: "X",
      scopeKinds: ["repo"],
    });
    reg("github_branch_delete", cfgFor(), "desc", schema, async () => ok());
    // The gateway does not consult client capabilities at all.
    expect(srv.registered.map((r) => r.name)).toEqual(["github_branch_delete"]);
  });

  test("standalone lists the tool only to a client that can prompt a person", () => {
    setConnectorMode("standalone");
    const srv = createLayerServer({ name: "t", version: "0" });
    const reg = createWriteToolRegistrar(srv, {
      connector: "github",
      scopeEnv: "X",
      scopeKinds: ["repo"],
    });
    reg("github_branch_delete", cfgFor(), "desc", schema, async () => ok());
    const listedTo = (clientCapabilities: Record<string, unknown>): string[] =>
      srv.toolsFor("list", { clientCapabilities }).map((t) => t.name);
    // Default-DENY: a client that declared no elicitation is not shown a tool it must not use.
    expect(listedTo({})).toEqual([]);
    expect(listedTo({ elicitation: { url: {} } })).toEqual([]);
    expect(listedTo({ elicitation: "yes" })).toEqual([]);
    // An empty object is how the revisions before 2025-11-25 declared form support.
    expect(listedTo({ elicitation: {} })).toEqual(["github_branch_delete"]);
    expect(listedTo({ elicitation: { form: {} } })).toEqual(["github_branch_delete"]);
    // Listing is not what makes it callable: the handler is always reachable, so a call from a
    // client that was never listed it is refused and RECORDED, not answered as an unknown tool.
    expect(srv.toolsFor("call", { clientCapabilities: {} }).map((t) => t.name)).toEqual([
      "github_branch_delete",
    ]);
  });

  test("a standalone connector that was not built by createConnectorServer does not start", () => {
    setConnectorMode("standalone");
    const cfg = { connector: "github", scopeEnv: "X", scopeKinds: ["repo"] };
    expect(() => createWriteToolRegistrar(gatewayServer(), cfg)).toThrow(
      "must be built with createConnectorServer",
    );
    const prepare = createPrepareToolRegistrar(gatewayServer(), cfg);
    expect(() =>
      prepare(
        "github_commit_prepare",
        { scopeTargetOf: () => ({ kind: "repo", value: "x" }) },
        "d",
        schema,
        async () => ok(),
      ),
    ).toThrow("must be built with createConnectorServer");
  });

  test("a gateway connector handed the standalone server does not register a write on it", () => {
    setConnectorMode("gateway");
    const reg = createWriteToolRegistrar(createLayerServer({ name: "t", version: "0" }), {
      connector: "github",
      scopeEnv: "X",
      scopeKinds: ["repo"],
    });
    expect(() => reg("github_branch_delete", cfgFor(), "desc", schema, async () => ok())).toThrow(
      "gateway mode needs the upstream server",
    );
  });

  test("a config with recoverable:false and NO capturePreState is rejected at registration", () => {
    setConnectorMode("gateway");
    const srv = gatewayServer();
    const reg = createWriteToolRegistrar(srv, {
      connector: "github",
      scopeEnv: "X",
      scopeKinds: ["repo"],
    });
    expect(() =>
      reg(
        "github_branch_delete",
        {
          mutates: "repo.branch.delete",
          recoverable: false,
          // capturePreState deliberately absent — that is what this case asserts.
          scopeTargetOf: (a: { branch: string }) => ({ kind: "repo", value: a.branch }),
        },
        "desc",
        schema,
        async () => ok(),
      ),
    ).toThrow(/capturePreState is required when recoverable is false/);
  });
});

describe("elicitation consent", () => {
  beforeEach(() => {
    resetConnectorModeForTests();
    setConnectorMode("standalone");
  });
  afterEach(() => {
    resetConnectorModeForTests();
  });

  test("accept with confirm:true runs the handler exactly once", async () => {
    let calls = 0;
    const srv = serverWith(() => Promise.resolve({ action: "accept", content: { confirm: true } }));
    const call = registerAndGet(srv, async () => {
      calls += 1;
      return ok();
    });
    await call({ branch: "acme/api" });
    expect(calls).toBe(1);
  });

  for (const action of ["decline", "cancel"] as const) {
    test(`${action} mutates NOTHING`, async () => {
      let calls = 0;
      const srv = serverWith(() => Promise.resolve({ action }));
      const call = registerAndGet(srv, async () => {
        calls += 1;
        return ok();
      });
      const res = await call({ branch: "acme/api" });
      expect(calls).toBe(0);
      expect(JSON.stringify(res)).toMatch(/not approved/i);
    });
  }

  test("accept with confirm:false is a REFUSAL — the action field alone is not consent", async () => {
    let calls = 0;
    const srv = serverWith(() =>
      Promise.resolve({ action: "accept", content: { confirm: false } }),
    );
    const call = registerAndGet(srv, async () => {
      calls += 1;
      return ok();
    });
    await call({ branch: "acme/api" });
    expect(calls).toBe(0);
  });

  test("a client that answers the prompt with an ERROR mutates nothing — fail-closed", async () => {
    let calls = 0;
    const srv = serverWith(() => Promise.reject(new Error("timed out")));
    const call = registerAndGet(srv, async () => {
      calls += 1;
      return ok();
    });
    const res = await call({ branch: "acme/api" });
    expect(calls).toBe(0);
    expect(JSON.stringify(res)).toMatch(/not approved/i);
  });

  test("the prompt carries the VERBATIM params, never a digest", async () => {
    let seen = "";
    const srv = serverWith((p) => {
      seen = p.message;
      return Promise.resolve({ action: "decline" });
    });
    const call = registerAndGet(srv, async () => ok());
    await call({ branch: "acme/api" });
    expect(seen).toContain("repo.branch.delete");
    expect(seen).toContain("acme/api");
  });
});

describe("empty-scope startup warning", () => {
  beforeEach(() => {
    resetConnectorModeForTests();
    setConnectorMode("standalone");
  });
  afterEach(() => {
    resetConnectorModeForTests();
  });

  test("warns on STDERR when the scope env is unset — stdout is the JSON-RPC channel", () => {
    const written: string[] = [];
    const realWrite = process.stderr.write.bind(process.stderr);
    process.stderr.write = (chunk: string) => {
      written.push(String(chunk));
      return true;
    };
    try {
      process.env["NIMBUS_MCP_TEST_WRITE_SCOPE"] = "";
      createWriteToolRegistrar(
        serverWith(() => Promise.resolve({ action: "decline" })),
        {
          connector: "github",
          scopeEnv: "NIMBUS_MCP_TEST_WRITE_SCOPE",
          scopeKinds: ["repo"],
        },
      );
    } finally {
      process.stderr.write = realWrite;
    }
    expect(written.join("")).toMatch(/is unset or empty, so every write tool will refuse/);
  });

  test("does NOT warn when a scope is configured", () => {
    const written: string[] = [];
    const realWrite = process.stderr.write.bind(process.stderr);
    process.stderr.write = (chunk: string) => {
      written.push(String(chunk));
      return true;
    };
    try {
      process.env["NIMBUS_MCP_TEST_WRITE_SCOPE"] = "repo:acme/api";
      createWriteToolRegistrar(
        serverWith(() => Promise.resolve({ action: "decline" })),
        {
          connector: "github",
          scopeEnv: "NIMBUS_MCP_TEST_WRITE_SCOPE",
          scopeKinds: ["repo"],
        },
      );
    } finally {
      process.stderr.write = realWrite;
    }
    expect(written.join("")).toBe("");
  });
});
