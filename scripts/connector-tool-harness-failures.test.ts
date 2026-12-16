/**
 * The failure paths of `captureStandaloneTools` and `StandaloneTools.call` that
 * `connector-tool-harness.test.ts` does not reach. A harness that hid one of them would turn the
 * connector tests built on it into tests that cannot fail.
 */

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { McpStateError } from "@nimbus-dev/sdk/mcp-server";
import { resetConnectorModeForTests, setConnectorMode } from "../shared/connector-mode.ts";
import { type ConnectorRegistrar, captureStandaloneTools } from "./connector-tool-harness.ts";

beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("standalone");
});
afterEach(resetConnectorModeForTests);

describe("captureStandaloneTools when registration fails", () => {
  it("fails, rather than reporting an empty surface, when nothing registers", () => {
    expect(() =>
      captureStandaloneTools((() => undefined) as ConnectorRegistrar, { elicitation: true }),
    ).toThrow("register…Tools registered no tools");
  });

  it("rethrows the connector's own failure, not the probe's wrong-shape one", () => {
    const register = ((first: unknown) => {
      if (typeof first === "function") throw new Error("expected MCP server with .tool");
      throw new Error("JIRA_BASE_URL is not set");
    }) as ConnectorRegistrar;
    expect(() => captureStandaloneTools(register, { elicitation: true })).toThrow(
      "JIRA_BASE_URL is not set",
    );
  });

  it("rethrows the first failure when every failure is the probe's", () => {
    let attempt = 0;
    const register = (() => {
      attempt += 1;
      throw new Error(`expected MCP server with .tool (attempt ${attempt})`);
    }) as ConnectorRegistrar;
    expect(() => captureStandaloneTools(register, { elicitation: true })).toThrow(
      "expected MCP server with .tool (attempt 1)",
    );
    expect(attempt).toBe(2);
  });
});

describe("StandaloneTools.call", () => {
  it("rejects with the protocol error's code and message when the layer answers one", async () => {
    // A request state that fails verification is the one thing the layer answers as a protocol
    // error (not as a tool error): the harness must say so, with the code.
    const { tools } = captureStandaloneTools(
      ((server: {
        tool: (n: string, d: string, s: object, h: () => Promise<never>) => unknown;
      }) => {
        server.tool("stale", "s", {}, () => Promise.reject(new McpStateError("mismatch")));
      }) as unknown as ConnectorRegistrar,
      { elicitation: true },
    );
    await expect(tools.call("stale")).rejects.toThrow(/^MCP error -32602: Invalid request state$/);
  });
});
