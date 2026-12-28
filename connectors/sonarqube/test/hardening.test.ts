import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  approvedStandaloneWrite,
  type CapturedTools,
  captureTools,
  errorOf,
  type StubReply,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { registerSonarqubeTools } from "../src/tools.ts";
import { cleanup, cloud, HOTSPOT, ISSUE, ISSUE_AFTER, MARKER, serve } from "./support.ts";

const ISSUE_SCOPE = { NIMBUS_MCP_SONARQUBE_WRITE_SCOPE: "issue:AX1" };
const HOTSPOT_SCOPE = { NIMBUS_MCP_SONARQUBE_WRITE_SCOPE: "hotspot:HS1" };
const issueArgs = { issueKey: "AX1", transition: "accept" };

beforeEach(() => {
  resetConnectorModeForTests();
});

afterEach(cleanup);

describe("the issue pre-state read (standalone)", () => {
  beforeEach(() => {
    setConnectorMode("standalone");
  });
  const run = () =>
    approvedStandaloneWrite(
      registerSonarqubeTools,
      ISSUE_SCOPE,
      "sonarqube_issue_transition",
      issueArgs,
    );

  /** The pre-state read answers `read`; the POST succeeds; return what the audit recorded as pre-state. */
  async function preStateWhen(read: StubReply): Promise<unknown> {
    serve((req) => (req.method === "GET" ? read : JSON.stringify({ issue: ISSUE_AFTER })));
    let written: Awaited<ReturnType<typeof approvedStandaloneWrite>> | undefined;
    await cloud(async () => {
      written = await run();
    });
    return written?.audit.find((e) => e.outcome === "executed")?.detail["preState"];
  }

  it("names Administer Issues and the user token on a 403", async () => {
    const pre = (await preStateWhen({ status: 403, body: "{}" })) as { captureFailed: string };
    expect(pre.captureFailed).toContain("Administer Issues");
    expect(pre.captureFailed).toMatch(/user token/);
  });

  it("calls a malformed 2xx malformed, without quoting it", async () => {
    const pre = (await preStateWhen(`{"issues":"${MARKER}"}`)) as { captureFailed: string };
    expect(pre.captureFailed).toContain("malformed response");
    expect(pre.captureFailed).not.toContain(MARKER);
  });

  it("says the issue is not found for an empty answer and for another key", async () => {
    for (const reply of [
      JSON.stringify({ issues: [] }),
      JSON.stringify({ issues: [{ ...ISSUE, key: "OTHER" }] }),
    ]) {
      expect(await preStateWhen(reply)).toEqual({
        captureFailed: "SonarQube: issue AX1 not found",
      });
    }
  });

  it("records a missing issueStatus as null", async () => {
    const { issueStatus: _drop, ...older } = ISSUE;
    serve((req) =>
      req.method === "GET"
        ? JSON.stringify({ issues: [older] })
        : JSON.stringify({ issue: ISSUE_AFTER }),
    );
    let audit: Awaited<ReturnType<typeof approvedStandaloneWrite>> | undefined;
    await cloud(async () => {
      audit = await run();
    });
    const executed = audit?.audit.find((e) => e.outcome === "executed");
    expect(executed?.detail["preState"]).toEqual({
      issueStatus: null,
      status: "OPEN",
      resolution: null,
    });
  });
});

describe("the hotspot pre-state read (standalone)", () => {
  beforeEach(() => {
    setConnectorMode("standalone");
  });

  it("names Administer Security Hotspots on a 403", async () => {
    serve({ status: 403, body: "{}" });
    await cloud(async () => {
      const e = await errorOf(
        approvedStandaloneWrite(registerSonarqubeTools, HOTSPOT_SCOPE, "sonarqube_hotspot_review", {
          hotspotKey: "HS1",
          status: "TO_REVIEW",
        }),
      );
      expect(e.message).toContain("Administer Security Hotspots");
    });
  });
});

describe("write POSTs and error bodies (gateway)", () => {
  let tools: CapturedTools;
  beforeEach(() => {
    setConnectorMode("gateway");
    tools = captureTools(registerSonarqubeTools);
  });

  it("says a malformed 2xx transition answer may have been applied", async () => {
    for (const body of [MARKER, `{"issue":{"rule":"r"}}`]) {
      serve(body);
      await cloud(async () => {
        const e = await errorOf(tools.call("sonarqube_issue_transition", issueArgs));
        expect(e.message).toBe("SonarQube: malformed response (the change may have been applied)");
      });
    }
  });

  it("reads at most 64 KB of an error body, then ignores the rest", async () => {
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        pulled += 1;
        c.enqueue(new TextEncoder().encode("x".repeat(30_000)));
        if (pulled > 100) c.close();
      },
    });
    const original = globalThis.fetch;
    globalThis.fetch = (() =>
      Promise.resolve(new Response(body, { status: 500 }))) as unknown as typeof fetch;
    try {
      await cloud(async () => {
        const e = await errorOf(tools.call("sonarqube_issue_transition", issueArgs));
        expect(e.message).toBe("SonarQube 500");
      });
    } finally {
      globalThis.fetch = original;
    }
    expect(pulled).toBeLessThan(10);
  });

  it("still reads a msg that sits inside the first 64 KB", async () => {
    serve({ status: 400, body: JSON.stringify({ errors: [{ msg: "bad" }] }) });
    await cloud(async () => {
      const e = await errorOf(tools.call("sonarqube_issue_transition", issueArgs));
      expect(e.message).toBe("SonarQube 400: bad");
    });
  });

  it("bounds the hotspot comment: 0 and 1001 refused, 1000 accepted", async () => {
    const stub = serve((req) =>
      req.method === "POST" ? { status: 204, body: "" } : JSON.stringify(HOTSPOT),
    );
    const review = (comment: string) =>
      tools.call("sonarqube_hotspot_review", { hotspotKey: "HS1", status: "TO_REVIEW", comment });
    await cloud(async () => {
      await expect(review("")).rejects.toThrow(/"comment"/);
      await expect(review("x".repeat(1001))).rejects.toThrow(/"comment"/);
      await review("x".repeat(1000));
    });
    expect(stub.calls.filter((c) => c.method === "POST")).toHaveLength(1);
  });
});
