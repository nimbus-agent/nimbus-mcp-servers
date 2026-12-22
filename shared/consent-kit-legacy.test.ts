/**
 * The standalone consent flow for a client that opens with `initialize`, scripted and through the
 * upstream MCP SDK's own client.
 */

import { describe, expect, test } from "bun:test";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";

import { connectUpstreamClient } from "../scripts/connector-tool-harness.ts";
import {
  ACCEPT,
  ARGS,
  kit,
  type Reply,
  TOOL,
  textOf,
  useStandaloneKit,
} from "../scripts/consent-kit-wire-fixtures.ts";
import { verifyAuditChain } from "./audit-chain.ts";
import type { LayerServer } from "./layer-server.ts";

useStandaloneKit();

describe("a client that opens with initialize", () => {
  /** A scripted legacy client that leaves the consent prompt for the test to answer. */
  async function legacyClient(server: LayerServer, timeoutMs?: number) {
    const sent: Reply[] = [];
    const connection = server.layer.connect(
      (m) => sent.push(m as unknown as Reply),
      timeoutMs === undefined ? {} : { legacyInputTimeoutMs: timeoutMs },
    );
    await connection.receive({
      jsonrpc: "2.0",
      id: 0,
      method: "initialize",
      params: { protocolVersion: "2025-11-25", capabilities: { elicitation: {} } },
    });
    const prompt = async (): Promise<Reply> => {
      for (let i = 0; i < 200; i += 1) {
        const found = sent.find((m) => m.method === "elicitation/create");
        if (found !== undefined) return found;
        await new Promise((resolve) => setTimeout(resolve, 1));
      }
      throw new Error("the server never asked");
    };
    return { sent, connection, prompt };
  }

  const CALL = {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: TOOL, arguments: ARGS },
  };

  test("is sent the older elicitation request, and its accept runs the write", async () => {
    const k = await kit();
    const client = await legacyClient(k.server);
    const call = client.connection.receive(CALL);
    const asked = await client.prompt();
    // The state never leaves the process in this era: the request carries the question only.
    expect(JSON.stringify(asked)).not.toContain("requestState");
    expect(asked.params?.["message"]).toContain("repo.branch.delete");
    await client.connection.receive({ jsonrpc: "2.0", id: asked.id, result: ACCEPT });
    await call;
    expect(k.ran()).toBe(1);
    expect(await k.audit()).toEqual(["requested", "accepted", "executed"]);
  });

  test("a call cancelled while its prompt is open records ONE declined and writes nothing", async () => {
    const k = await kit();
    const client = await legacyClient(k.server);
    const call = client.connection.receive(CALL);
    await client.prompt();
    await client.connection.receive({
      jsonrpc: "2.0",
      method: "notifications/cancelled",
      params: { requestId: 1 },
    });
    await call;
    expect(k.ran()).toBe(0);
    expect(await k.audit()).toEqual(["requested", "declined"]);
    expect(await verifyAuditChain(k.log)).toMatchObject({ ok: true });
    // A cancelled call is not answered.
    expect(client.sent.some((m) => m.id === 1)).toBe(false);
  });

  test("a prompt nobody answers in time records ONE declined and writes nothing", async () => {
    const k = await kit();
    const client = await legacyClient(k.server, 5);
    await client.connection.receive(CALL);
    expect(k.ran()).toBe(0);
    expect(await k.audit()).toEqual(["requested", "declined"]);
    expect(textOf(client.sent.find((m) => m.id === 1) ?? {})).toContain("not approved");
  });

  test("an answer that arrives after the timeout does not run the write", async () => {
    const k = await kit();
    const client = await legacyClient(k.server, 5);
    await client.connection.receive(CALL);
    const asked = await client.prompt();
    await client.connection.receive({ jsonrpc: "2.0", id: asked.id, result: ACCEPT });
    expect(k.ran()).toBe(0);
  });
});

describe("the upstream MCP SDK's own client, against a standalone connector", () => {
  /** Connects the upstream client with an elicitation handler that gives `answer`. */
  async function upstream(server: LayerServer, answer: Record<string, unknown>) {
    const prompts: string[] = [];
    const client = await connectUpstreamClient(server, { elicitation: {} });
    client.setRequestHandler(ElicitRequestSchema, (request) => {
      prompts.push(request.params.message);
      return answer as { action: "accept" | "decline" | "cancel" };
    });
    return { client, prompts };
  }

  test("lists the write, is prompted through its own elicitation handler, and an accept runs it", async () => {
    const k = await kit();
    const { client, prompts } = await upstream(k.server, ACCEPT);
    try {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual([TOOL, "github_commit_prepare"]);
      const result = await client.callTool({ name: TOOL, arguments: ARGS });
      expect(result.isError).toBeUndefined();
      expect(prompts).toHaveLength(1);
      expect(prompts[0]).toContain("repo.branch.delete");
      expect(k.ran()).toBe(1);
    } finally {
      await client.close();
    }
  });

  test("a decline from its handler writes nothing", async () => {
    const k = await kit();
    const { client } = await upstream(k.server, { action: "decline" });
    try {
      const result = await client.callTool({ name: TOOL, arguments: ARGS });
      expect(JSON.stringify(result.content)).toContain("not approved");
      expect(k.ran()).toBe(0);
      expect(await k.audit()).toEqual(["requested", "declined"]);
    } finally {
      await client.close();
    }
  });

  test("a client that declared no elicitation is not listed the write", async () => {
    const k = await kit();
    const client = await connectUpstreamClient(k.server);
    try {
      expect((await client.listTools()).tools.map((t) => t.name)).toEqual([
        "github_commit_prepare",
      ]);
    } finally {
      await client.close();
    }
  });
});
