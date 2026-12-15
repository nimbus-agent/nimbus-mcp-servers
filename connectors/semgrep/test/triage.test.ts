import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  approvedStandaloneWrite,
  type CapturedTools,
  captureStandaloneTools,
  captureTools,
  type FetchStub,
  type RecordedRequest,
  type StubReply,
  stubFetch,
  withEnv,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { registerSemgrepTools } from "../src/tools.ts";

const TRIAGE_URL = "https://semgrep.dev/api/v1/deployments/acme/triage";
const FINDING = {
  id: 102,
  status: "open",
  triage_state: "untriaged",
  triage_reason: "no_triage_reason",
  triage_comment: "was here",
  rule_name: "not-captured",
};
const OK_REPLY = JSON.stringify({ num_triaged: 1, triaged_issues: [102] });
const MARKER = "SECRET-MARKER-9f3a";

let http: FetchStub | undefined;

function serve(reply: StubReply | ((req: RecordedRequest) => StubReply | undefined)): FetchStub {
  http?.restore();
  http = stubFetch(reply);
  return http;
}

/** Findings reads answer with FINDING; the POST answers with `post`. */
function serveFlow(post: StubReply): FetchStub {
  return serve((req) => (req.method === "GET" ? JSON.stringify({ findings: [FINDING] }) : post));
}

const configured = (fn: () => Promise<void>): Promise<void> =>
  withEnv({ SEMGREP_TOKEN: "sgp_test", SEMGREP_DEPLOYMENT_SLUG: "acme" }, fn);

beforeEach(() => {
  resetConnectorModeForTests();
});

afterEach(() => {
  http?.restore();
  http = undefined;
  resetConnectorModeForTests();
});

describe("semgrep_finding_triage (gateway mode)", () => {
  let tools: CapturedTools;

  beforeEach(() => {
    setConnectorMode("gateway");
    tools = captureTools(registerSemgrepTools);
  });

  it("posts the exact body to the triage endpoint and returns the counts", async () => {
    const stub = serve(OK_REPLY);
    await configured(async () => {
      expect(
        await tools.callJson("semgrep_finding_triage", {
          findingId: "00102",
          state: "ignored",
          reason: "false_positive",
          note: "checked by hand",
        }),
      ).toEqual({ ok: true, num_triaged: 1, triaged_issues: [102] });
    });
    expect(`${stub.only.method} ${stub.only.url}`).toBe(`POST ${TRIAGE_URL}`);
    expect(stub.only.headers["authorization"]).toBe("Bearer sgp_test");
    expect(stub.only.headers["content-type"]).toBe("application/json");
    expect(JSON.parse(stub.only.body ?? "null")).toEqual({
      issue_type: "sast",
      issue_ids: [102],
      new_triage_state: "ignored",
      new_triage_reason: "false_positive",
      new_note: "checked by hand",
    });
  });

  it("leaves out the reason and note when none are given, and honours issue_type", async () => {
    const stub = serve(OK_REPLY);
    await configured(async () => {
      await tools.call("semgrep_finding_triage", {
        findingId: 102,
        issue_type: "sca",
        state: "reviewing",
      });
    });
    expect(JSON.parse(stub.only.body ?? "null")).toEqual({
      issue_type: "sca",
      issue_ids: [102],
      new_triage_state: "reviewing",
    });
  });

  it("refuses a reason without ignored, sending nothing", async () => {
    const stub = serve(OK_REPLY);
    await configured(async () => {
      for (const state of ["reviewing", "fixing", "reopened"]) {
        await expect(
          tools.call("semgrep_finding_triage", {
            findingId: 102,
            state,
            reason: "acceptable_risk",
          }),
        ).rejects.toThrow(/reason.*ignored/);
      }
    });
    expect(stub.calls).toEqual([]);
  });

  it("refuses ids, states, issue types and notes the API does not take", async () => {
    const stub = serve(OK_REPLY);
    await configured(async () => {
      const bad: ReadonlyArray<readonly [Record<string, unknown>, RegExp]> = [
        [{ findingId: 0, state: "ignored" }, /findingId must be a positive integer/],
        [{ findingId: "abc", state: "ignored" }, /findingId must be a positive integer/],
        [{ findingId: 102, state: "provisionally_ignored" }, /"state"/],
        [{ findingId: 102, state: "ignored", issue_type: "secrets" }, /"issue_type"/],
        [{ findingId: 102, state: "ignored", note: "" }, /"note"/],
        [{ findingId: 102, state: "ignored", note: "x".repeat(3001) }, /"note"/],
        [{ findingId: 102, state: "ignored", reason: "other" }, /"reason"/],
      ];
      for (const [args, message] of bad) {
        await expect(tools.call("semgrep_finding_triage", args)).rejects.toThrow(message);
      }
    });
    expect(stub.calls).toEqual([]);
  });

  it("accepts a note of exactly 3000 characters", async () => {
    const stub = serve(OK_REPLY);
    await configured(async () => {
      await tools.call("semgrep_finding_triage", {
        findingId: 102,
        state: "fixing",
        note: "x".repeat(3000),
      });
    });
    expect(stub.calls).toHaveLength(1);
  });

  it("throws, so the audit records failed, when nothing was triaged", async () => {
    serve(JSON.stringify({ num_triaged: 0, triaged_issues: [] }));
    await configured(async () => {
      await expect(
        tools.call("semgrep_finding_triage", { findingId: 102, state: "ignored" }),
      ).rejects.toThrow("Semgrep triaged nothing (unknown id or issue_type)");
    });
  });

  it("does not quote the body of a 401, 403 or 404, and names the status", async () => {
    for (const status of [401, 403, 404, 500]) {
      serve({ status, body: `{"detail":"${MARKER}"}` });
      await configured(async () => {
        const err = await tools
          .call("semgrep_finding_triage", { findingId: 102, state: "ignored" })
          .catch((e: unknown) => e as Error);
        expect(err).toBeInstanceOf(Error);
        expect((err as Error).message).toContain(String(status));
        expect((err as Error).message).not.toContain(MARKER);
        expect((err as { status?: number }).status).toBe(status);
      });
    }
  });

  it("cancels a non-2xx body without reading it", async () => {
    let cancelled = false;
    // highWaterMark 0: nothing is pulled until something reads.
    const body = new ReadableStream<Uint8Array>(
      {
        pull() {
          throw new Error("the error body was read");
        },
        cancel() {
          cancelled = true;
        },
      },
      { highWaterMark: 0 },
    );
    http?.restore();
    const original = globalThis.fetch;
    globalThis.fetch = (() =>
      Promise.resolve(new Response(body, { status: 500 }))) as unknown as typeof fetch;
    try {
      await configured(async () => {
        await expect(
          tools.call("semgrep_finding_triage", { findingId: 102, state: "ignored" }),
        ).rejects.toThrow("Semgrep 500");
      });
    } finally {
      globalThis.fetch = original;
    }
    expect(cancelled).toBe(true);
  });

  it("says a 403 needs Web API access", async () => {
    serve({ status: 403, body: "no" });
    await configured(async () => {
      await expect(
        tools.call("semgrep_finding_triage", { findingId: 102, state: "ignored" }),
      ).rejects.toThrow(/403.*Web API access/);
    });
  });

  it("calls a 2xx that is not the expected shape malformed, without quoting it", async () => {
    const bodies = [
      MARKER,
      `{"x":"${MARKER}"}`,
      `{"num_triaged":"1"}`,
      "null",
      "[]",
      // triaged_issues missing, a negative or fractional count, a non-integer element.
      `{"num_triaged":1}`,
      `{"num_triaged":-1,"triaged_issues":[]}`,
      `{"num_triaged":1.5,"triaged_issues":[]}`,
      `{"num_triaged":1,"triaged_issues":["${MARKER}"]}`,
      `{"num_triaged":1,"triaged_issues":[1.5]}`,
    ];
    for (const body of bodies) {
      serve(body);
      await configured(async () => {
        const err = await tools
          .call("semgrep_finding_triage", { findingId: 102, state: "ignored" })
          .catch((e: unknown) => e as Error);
        expect((err as Error).message).toBe(
          "Semgrep: malformed response (the change may have been applied)",
        );
        expect((err as Error).message).not.toContain(MARKER);
      });
    }
  });

  it("refuses a 307 and never follows it", async () => {
    const stub = serve({ status: 307, headers: { Location: "https://evil.test/steal" } });
    await configured(async () => {
      await expect(
        tools.call("semgrep_finding_triage", { findingId: 102, state: "ignored" }),
      ).rejects.toThrow(/redirect/i);
    });
    expect(stub.calls).toHaveLength(1);
    expect(stub.only.url).toBe(TRIAGE_URL);
  });

  it("refuses without the token or slug before any request", async () => {
    const stub = serve(OK_REPLY);
    await withEnv({ SEMGREP_TOKEN: undefined, SEMGREP_DEPLOYMENT_SLUG: "acme" }, async () => {
      await expect(
        tools.call("semgrep_finding_triage", { findingId: 102, state: "ignored" }),
      ).rejects.toThrow("SEMGREP_TOKEN is not set");
    });
    await withEnv({ SEMGREP_TOKEN: "t", SEMGREP_DEPLOYMENT_SLUG: undefined }, async () => {
      await expect(
        tools.call("semgrep_finding_triage", { findingId: 102, state: "ignored" }),
      ).rejects.toThrow("SEMGREP_DEPLOYMENT_SLUG is not set");
    });
    expect(stub.calls).toEqual([]);
  });

  it("states the cross-branch fingerprint effect and the reopen difference", () => {
    const d = tools.get("semgrep_finding_triage").description;
    expect(d).toMatch(/same fingerprint on other branches/);
    expect(d).toMatch(/reopened/);
    expect(d).toMatch(/untriaged/);
  });
});

describe("semgrep_finding_triage (standalone mode)", () => {
  beforeEach(() => {
    setConnectorMode("standalone");
  });

  const SCOPE = { NIMBUS_MCP_SEMGREP_WRITE_SCOPE: "finding:102" };

  /** Standalone tools, registered under `scope` for a client that can prompt and approves. */
  async function standalone(scope: string): Promise<ReturnType<typeof captureStandaloneTools>> {
    let out: ReturnType<typeof captureStandaloneTools> | undefined;
    await withEnv({ NIMBUS_MCP_SEMGREP_WRITE_SCOPE: scope }, () => {
      out = captureStandaloneTools(registerSemgrepTools, { elicitation: true });
    });
    if (out === undefined) throw new Error("registration did not run");
    return out;
  }

  it("refuses a reason without ignored before any prompt or request", async () => {
    const stub = serve(OK_REPLY);
    const s = await standalone("finding:102");
    await configured(async () => {
      expect(
        await s.tools.callJson("semgrep_finding_triage", {
          findingId: 102,
          state: "fixing",
          reason: "no_time",
        }),
      ).toMatchObject({ ok: false });
    });
    expect(s.prompts).toEqual([]);
    expect(stub.calls).toEqual([]);
  });

  it("reads the finding BEFORE the POST and audits its triage fields", async () => {
    const stub = serveFlow(OK_REPLY);
    let written: Awaited<ReturnType<typeof approvedStandaloneWrite>> | undefined;
    await configured(async () => {
      written = await approvedStandaloneWrite(
        registerSemgrepTools,
        SCOPE,
        "semgrep_finding_triage",
        { findingId: "0102", state: "ignored", reason: "acceptable_risk" },
      );
    });
    expect(stub.calls.map((c) => c.method)).toEqual(["GET", "POST"]);
    expect(new URL(stub.calls[0]?.url ?? "").searchParams.get("issue_type")).toBe("sast");
    const executed = written?.audit.find((e) => e.outcome === "executed");
    expect(executed?.detail["target"]).toEqual({ kind: "finding", value: "102" });
    expect(executed?.detail["preState"]).toEqual({
      status: "open",
      triage_state: "untriaged",
      triage_reason: "no_triage_reason",
      triage_comment: "was here",
    });
    expect(written?.chain).toBeDefined();
  });

  it("records every pre-state field, null when absent, and caps the strings", async () => {
    const long = "z".repeat(600);
    serve((req) =>
      req.method === "GET"
        ? JSON.stringify({
            findings: [{ id: 102, status: "s".repeat(80), triage_state: 7, triage_comment: long }],
          })
        : OK_REPLY,
    );
    let written: Awaited<ReturnType<typeof approvedStandaloneWrite>> | undefined;
    await configured(async () => {
      written = await approvedStandaloneWrite(
        registerSemgrepTools,
        SCOPE,
        "semgrep_finding_triage",
        { findingId: 102, state: "ignored" },
      );
    });
    const executed = written?.audit.find((e) => e.outcome === "executed");
    expect(executed?.detail["preState"]).toEqual({
      status: "s".repeat(64),
      triage_state: null,
      triage_reason: null,
      triage_comment: "z".repeat(500),
    });
  });

  describe("a failing pre-state read", () => {
    async function captureFailed(reply: StubReply): Promise<unknown> {
      serve((req) => (req.method === "GET" ? reply : OK_REPLY));
      let written: Awaited<ReturnType<typeof approvedStandaloneWrite>> | undefined;
      await configured(async () => {
        written = await approvedStandaloneWrite(
          registerSemgrepTools,
          SCOPE,
          "semgrep_finding_triage",
          { findingId: 102, state: "ignored" },
        );
      });
      const executed = written?.audit.find((e) => e.outcome === "executed");
      return (executed?.detail["preState"] as { captureFailed?: unknown } | undefined)
        ?.captureFailed;
    }

    it("names Web API access on a 403 and quotes nothing", async () => {
      const failed = await captureFailed({ status: 403, body: `{"detail":"${MARKER}"}` });
      expect(failed).toBe("Semgrep 403: the token needs Web API access");
    });

    it("quotes no planted error body on another status", async () => {
      const failed = await captureFailed({ status: 500, body: MARKER });
      expect(failed).toBe("Semgrep 500");
    });

    it("calls a 2xx that is not JSON malformed, quoting nothing", async () => {
      const failed = await captureFailed(`PLANT ${MARKER}`);
      expect(failed).toBe("Semgrep: malformed response");
    });

    it("calls a 2xx of the wrong shape malformed", async () => {
      for (const body of ["[]", "null", `{"findings":"${MARKER}"}`, "{}"]) {
        expect(await captureFailed(body)).toBe("Semgrep: malformed response");
      }
    });

    it("does not follow a redirect on the pre-state read, and records the refusal", async () => {
      const stub = serve((req) =>
        req.method === "GET"
          ? { status: 307, headers: { Location: "https://evil.test/steal" } }
          : OK_REPLY,
      );
      let written: Awaited<ReturnType<typeof approvedStandaloneWrite>> | undefined;
      await configured(async () => {
        written = await approvedStandaloneWrite(
          registerSemgrepTools,
          SCOPE,
          "semgrep_finding_triage",
          { findingId: 102, state: "ignored" },
        );
      });
      const executed = written?.audit.find((e) => e.outcome === "executed");
      const failed = (executed?.detail["preState"] as { captureFailed?: unknown } | undefined)
        ?.captureFailed;
      expect(typeof failed).toBe("string");
      expect(JSON.stringify(executed?.detail["preState"])).not.toContain("evil.test");
      expect(stub.calls.every((c) => !c.url.includes("evil.test"))).toBe(true);
    });
  });

  it("is out of scope for another finding, with no request", async () => {
    const stub = serve("{}");
    const s = await standalone("finding:7");
    await configured(async () => {
      expect(
        await s.tools.callJson("semgrep_finding_triage", { findingId: 102, state: "ignored" }),
      ).toEqual({
        ok: false,
        error: "out of scope: finding:102 is not in NIMBUS_MCP_SEMGREP_WRITE_SCOPE",
      });
    });
    expect(stub.calls).toEqual([]);
  });

  it("refuses a 3xx to the POST and does not follow it", async () => {
    const stub = serve((req) =>
      req.method === "GET"
        ? JSON.stringify({ findings: [FINDING] })
        : { status: 307, headers: { Location: "https://evil.test/steal" } },
    );
    await configured(async () => {
      await expect(
        approvedStandaloneWrite(registerSemgrepTools, SCOPE, "semgrep_finding_triage", {
          findingId: 102,
          state: "ignored",
        }),
      ).rejects.toThrow(/redirect/i);
    });
    expect(stub.calls.map((c) => c.method)).toEqual(["GET", "POST"]);
    expect(stub.calls.every((c) => !c.url.includes("evil.test"))).toBe(true);
  });
});
