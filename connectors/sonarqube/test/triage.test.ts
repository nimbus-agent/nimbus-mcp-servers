import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import {
  approvedStandaloneWrite,
  type CapturedTools,
  captureStandaloneTools,
  captureTools,
  withEnv,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { registerSonarqubeTools } from "../src/tools.ts";
import {
  cleanup,
  cloud,
  errorOf,
  form,
  ISSUE,
  ISSUE_AFTER,
  MARKER,
  serve,
  TRANSITION_URL,
} from "./support.ts";

beforeEach(() => {
  resetConnectorModeForTests();
});

afterEach(cleanup);

describe("sonarqube_issue_transition (gateway mode)", () => {
  let tools: CapturedTools;
  beforeEach(() => {
    setConnectorMode("gateway");
    tools = captureTools(registerSonarqubeTools);
  });
  const call = (args: Record<string, unknown> = {}) =>
    tools.call("sonarqube_issue_transition", { issueKey: "AX1", transition: "accept", ...args });

  it("posts the exact form and returns exactly the six issue keys", async () => {
    const stub = serve(JSON.stringify({ issue: ISSUE_AFTER }));
    await cloud(async () => {
      await call({ comment: "reviewed by hand" });
    });
    expect(`${stub.only.method} ${stub.only.url}`).toBe(`POST ${TRANSITION_URL}`);
    expect(stub.only.headers["content-type"]).toBe("application/x-www-form-urlencoded");
    expect(stub.only.headers["authorization"]).toBe("Bearer squ_test");
    expect(form(stub.only)).toEqual({
      issue: "AX1",
      transition: "accept",
      comment: "reviewed by hand",
    });
    let out: unknown;
    await cloud(async () => {
      out = await tools.callJson("sonarqube_issue_transition", {
        issueKey: "AX1",
        transition: "falsepositive",
      });
    });
    expect(out).toEqual({
      ok: true,
      issue: {
        key: "AX1",
        issueStatus: "ACCEPTED",
        status: "RESOLVED",
        resolution: "WONTFIX",
        rule: "typescript:S5332",
        project: "acme",
      },
    });
    expect(Object.keys((out as { issue: object }).issue).sort()).toEqual(
      ["issueStatus", "key", "project", "resolution", "rule", "status"].sort(),
    );
  });

  it("leaves the comment out when none is given, and bounds it to 1000", async () => {
    const stub = serve(JSON.stringify({ issue: ISSUE_AFTER }));
    await cloud(async () => {
      await call({ transition: "reopen" });
      await expect(call({ comment: "" })).rejects.toThrow(/"comment"/);
      await expect(call({ comment: "x".repeat(1001) })).rejects.toThrow(/"comment"/);
      await expect(call({ transition: "wontfix" })).rejects.toThrow(/"transition"/);
      await call({ comment: "x".repeat(1000) });
    });
    expect(stub.calls).toHaveLength(2);
    expect(form(stub.calls[0])).toEqual({ issue: "AX1", transition: "reopen" });
  });

  it("names the permission and the token type on a 403", async () => {
    serve({ status: 403, body: "{}" });
    await cloud(async () => {
      const e = await errorOf(call());
      expect(e.message).toMatch(/403/);
      expect(e.message).toContain("Administer Issues");
      expect(e.message).toMatch(/user token/);
      expect(e.message).toMatch(/scoped organization tokens/);
      expect((e as { status?: number }).status).toBe(403);
    });
  });

  it("joins error messages, capped at 200 characters", async () => {
    serve({
      status: 400,
      body: JSON.stringify({ errors: [{ msg: "first" }, { msg: "y".repeat(400) }] }),
    });
    await cloud(async () => {
      const e = await errorOf(call());
      expect(e.message).toContain("SonarQube 400: first; yyy");
      expect(e.message).not.toContain("y".repeat(201));
      expect(e.message.length).toBeLessThanOrEqual("SonarQube 400: ".length + 200);
    });
  });

  it("never echoes an HTML or non-error JSON body, naming the status alone", async () => {
    for (const body of [`<html>${MARKER}</html>`, `{"x":"${MARKER}"}`, `{"errors":"${MARKER}"}`]) {
      serve({ status: 502, body });
      await cloud(async () => {
        const e = await errorOf(call());
        expect(e.message).toBe("SonarQube 502");
      });
    }
  });

  it("calls a 2xx that is not the expected shape malformed, without quoting it", async () => {
    const bodies = [
      MARKER,
      "null",
      "[]",
      `{"x":"${MARKER}"}`,
      `{"issue":"${MARKER}"}`,
      `{"issue":{"rule":"r"}}`,
    ];
    for (const body of bodies) {
      serve(body);
      await cloud(async () => {
        const e = await errorOf(call());
        expect(e.message).toContain("malformed response");
        expect(e.message).not.toContain(MARKER);
      });
    }
  });

  it("refuses a 307 and never follows it", async () => {
    const stub = serve({ status: 307, headers: { Location: "https://evil.test/steal" } });
    await cloud(async () => {
      await expect(call()).rejects.toThrow(/redirect/i);
    });
    expect(stub.calls).toHaveLength(1);
    expect(stub.only.url).toBe(TRANSITION_URL);
  });

  it("refuses a plain-http, non-loopback base before any request", async () => {
    const stub = serve(JSON.stringify({ issue: ISSUE_AFTER }));
    await cloud(
      async () => {
        await expect(call()).rejects.toThrow(/https/);
      },
      { SONARQUBE_URL: "http://sonar.internal.example" },
    );
    expect(stub.calls).toEqual([]);
  });

  it("describes reopen as the undo that leaves the issue OPEN", () => {
    const d = tools.get("sonarqube_issue_transition").description;
    expect(d).toMatch(/reopen/);
    expect(d).toMatch(/OPEN/);
    expect(d).toMatch(/CONFIRMED/);
  });
});

describe("sonarqube_issue_transition (standalone mode)", () => {
  beforeEach(() => {
    setConnectorMode("standalone");
  });
  const SCOPE = { NIMBUS_MCP_SONARQUBE_WRITE_SCOPE: "issue:AX1" };

  it("reads the issue BEFORE the POST and audits status, issueStatus and resolution", async () => {
    const stub = serve((req) =>
      req.method === "GET"
        ? JSON.stringify({ issues: [{ ...ISSUE, resolution: undefined }] })
        : JSON.stringify({ issue: ISSUE_AFTER }),
    );
    let written: Awaited<ReturnType<typeof approvedStandaloneWrite>> | undefined;
    await cloud(async () => {
      written = await approvedStandaloneWrite(
        registerSonarqubeTools,
        SCOPE,
        "sonarqube_issue_transition",
        { issueKey: "AX1", transition: "accept" },
      );
    });
    expect(stub.calls.map((c) => c.method)).toEqual(["GET", "POST"]);
    const read = new URL(stub.calls[0]?.url ?? "");
    expect(`${read.origin}${read.pathname}`).toBe("https://sonarcloud.io/api/issues/search");
    expect(Object.fromEntries(read.searchParams)).toEqual({ issues: "AX1", ps: "1" });
    const executed = written?.audit.find((e) => e.outcome === "executed");
    expect(executed?.detail["target"]).toEqual({ kind: "issue", value: "AX1" });
    expect(executed?.detail["preState"]).toEqual({
      issueStatus: "OPEN",
      status: "OPEN",
      resolution: null,
    });
  });

  it("is out of scope for another issue, with no request", async () => {
    const stub = serve("{}");
    let out: ReturnType<typeof captureStandaloneTools> | undefined;
    await withEnv({ NIMBUS_MCP_SONARQUBE_WRITE_SCOPE: "issue:OTHER" }, () => {
      out = captureStandaloneTools(registerSonarqubeTools, { elicitation: true });
    });
    await cloud(async () => {
      expect(
        await out?.tools.callJson("sonarqube_issue_transition", {
          issueKey: "AX1",
          transition: "accept",
        }),
      ).toMatchObject({ ok: false, error: expect.stringContaining("out of scope") });
    });
    expect(stub.calls).toEqual([]);
  });

  it("refuses a 3xx to the POST and does not follow it", async () => {
    const stub = serve((req) =>
      req.method === "GET"
        ? JSON.stringify({ issues: [ISSUE] })
        : { status: 307, headers: { Location: "https://evil.test/steal" } },
    );
    await cloud(async () => {
      await expect(
        approvedStandaloneWrite(registerSonarqubeTools, SCOPE, "sonarqube_issue_transition", {
          issueKey: "AX1",
          transition: "accept",
        }),
      ).rejects.toThrow(/redirect/i);
    });
    expect(stub.calls.map((c) => c.method)).toEqual(["GET", "POST"]);
    expect(stub.calls.every((c) => !c.url.includes("evil.test"))).toBe(true);
  });

  it("refuses a plain-http, non-loopback base before any prompt or request", async () => {
    const stub = serve(JSON.stringify({ issues: [ISSUE] }));
    let s: ReturnType<typeof captureStandaloneTools> | undefined;
    await withEnv(SCOPE, () => {
      s = captureStandaloneTools(registerSonarqubeTools, { elicitation: true });
    });
    await cloud(
      async () => {
        expect(
          await s?.tools.callJson("sonarqube_issue_transition", {
            issueKey: "AX1",
            transition: "accept",
          }),
        ).toMatchObject({
          ok: false,
          error: expect.stringContaining("must be https"),
        });
      },
      { SONARQUBE_URL: "http://sonar.internal.example" },
    );
    expect(s?.prompts).toEqual([]);
    expect(stub.calls).toEqual([]);
  });
});

describe("sonarqube error replies that cannot be read", () => {
  it("still reports the status when the error body fails while being read", async () => {
    setConnectorMode("gateway");
    const tools = captureTools(registerSonarqubeTools);
    const broken = new ReadableStream({
      start(controller) {
        controller.error(new Error("connection cut"));
      },
    });
    const fetchStub = spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(broken, { status: 500 }),
    );
    try {
      await cloud(async () => {
        const e = await errorOf(
          tools.call("sonarqube_issue_transition", { issueKey: "AX1", transition: "accept" }),
        );
        expect(e.message).toContain("500");
        expect(e.message).not.toContain("connection cut");
      });
    } finally {
      fetchStub.mockRestore();
    }
  });
});
