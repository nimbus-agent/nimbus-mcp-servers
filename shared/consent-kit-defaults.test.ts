/**
 * What the kit does when nothing overrides it: the stderr record of a standalone connector, and the
 * refusal of half a retry by the open prompts themselves.
 */

import { describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { useStandaloneKit } from "../scripts/consent-kit-wire-fixtures.ts";
import { createOpenPrompts } from "./consent-kit/open-prompts.ts";
import { createConsentContext } from "./consent-kit/record.ts";
import { createLayerServer } from "./layer-server.ts";

useStandaloneKit();

describe("a standalone connector's second record channel", () => {
  test("names the connector, the tool and the outcome on stderr, and no parameter", async () => {
    delete process.env["NIMBUS_MCP_AUDIT_LOG"];
    const written: string[] = [];
    const realWrite = process.stderr.write;
    process.stderr.write = (chunk: string | Uint8Array) => {
      written.push(String(chunk));
      return true;
    };
    try {
      const context = createConsentContext(createLayerServer({ name: "d", version: "0" }), {
        connector: "github",
        scopeEnv: "NIMBUS_MCP_TEST_WRITE_SCOPE",
        scopeKinds: ["repo"],
      });
      await context.record("github_branch_delete", "declined", { branch: "acme/secret-branch" });
    } finally {
      process.stderr.write = realWrite;
    }
    expect(written).toEqual(["nimbus-connector github: github_branch_delete declined\n"]);
  });
});

describe("the audit log path", () => {
  const cfg = {
    connector: "github",
    scopeEnv: "NIMBUS_MCP_TEST_WRITE_SCOPE",
    scopeKinds: ["repo"],
  } as const;

  function contextWith(path: string | undefined): () => unknown {
    return () => {
      const before = process.env["NIMBUS_MCP_AUDIT_LOG"];
      if (path === undefined) delete process.env["NIMBUS_MCP_AUDIT_LOG"];
      else process.env["NIMBUS_MCP_AUDIT_LOG"] = path;
      try {
        return createConsentContext(createLayerServer({ name: "d", version: "0" }), cfg);
      } finally {
        if (before === undefined) delete process.env["NIMBUS_MCP_AUDIT_LOG"];
        else process.env["NIMBUS_MCP_AUDIT_LOG"] = before;
      }
    };
  }

  test("a relative path is refused when the connector starts", () => {
    for (const relative of ["relative-audit.jsonl", "./logs/audit.jsonl", "logs/audit.jsonl"]) {
      expect(contextWith(relative)).toThrow("NIMBUS_MCP_AUDIT_LOG must be an absolute path");
    }
  });

  test("an absolute path, an empty value and no value are accepted", () => {
    expect(contextWith(join(tmpdir(), "nimbus-audit-path-test.jsonl"))).not.toThrow();
    expect(contextWith("")).not.toThrow();
    expect(contextWith(undefined)).not.toThrow();
  });
});

describe("redeeming half a retry", () => {
  const prompts = createOpenPrompts(async () => {});

  test.each([
    ["a state with no answer", { requestState: "state" }],
    ["an answer with no state", { inputResponses: {} }],
  ])("%s is a malformed request state", (_name, ctx) => {
    expect(() => prompts.redeem("digest", ctx as never)).toThrow("refused (malformed)");
  });
});
