import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  approvedStandaloneWrite,
  captureStandaloneTools,
  type FetchStub,
  type RecordedRequest,
  type StubReply,
  stubFetch,
  withEnv,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { registerGitguardianTools } from "../src/tools.ts";
import { plantedIncident } from "./fixtures.ts";

const SCOPE = { NIMBUS_MCP_GITGUARDIAN_WRITE_SCOPE: "incident:4242" };
const API = "https://api.gitguardian.com/v1/incidents/secrets/4242";
const after = plantedIncident({ status: "RESOLVED", secret_revoked: true });

let http: FetchStub | undefined;

function serve(reply: StubReply | ((req: RecordedRequest) => StubReply | undefined)): FetchStub {
  http?.restore();
  http = stubFetch(reply);
  return http;
}

const configured = <T>(fn: () => Promise<T>, extra: Record<string, string | undefined> = {}) =>
  withEnv({ GITGUARDIAN_API_KEY: "gg_test_key", GITGUARDIAN_API_URL: undefined, ...extra }, fn);

beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("standalone");
});

afterEach(() => {
  http?.restore();
  http = undefined;
  resetConnectorModeForTests();
});

const valid = { id: 4242, status: "RESOLVED", secret_revoked: true };

describe("gitguardian_incident_set_status (standalone)", () => {
  it("refuses each invalid combination before any prompt or request", async () => {
    const stub = serve("{}");
    let s: ReturnType<typeof captureStandaloneTools> | undefined;
    await withEnv(SCOPE, () => {
      s = captureStandaloneTools(registerGitguardianTools, { elicitation: true });
    });
    const cases: ReadonlyArray<readonly [Record<string, unknown>, string]> = [
      [{ status: "RESOLVED" }, "secret_revoked is required with status RESOLVED"],
      [
        { status: "IGNORED", secret_revoked: true, ignore_reason: "low_risk" },
        "secret_revoked is only allowed with status RESOLVED",
      ],
      [{ status: "IGNORED" }, "ignore_reason is required with status IGNORED"],
      [
        { status: "RESOLVED", secret_revoked: true, ignore_reason: "invalid" },
        "ignore_reason is only allowed with status IGNORED",
      ],
    ];
    await configured(async () => {
      for (const [args, message] of cases) {
        expect(
          await s?.tools.callJson("gitguardian_incident_set_status", { id: 4242, ...args }),
        ).toMatchObject({ ok: false, error: expect.stringContaining(message) });
      }
    });
    expect(s?.prompts).toEqual([]);
    expect(stub.calls).toEqual([]);
  });

  it("refuses an http, non-loopback base before any prompt or request", async () => {
    const stub = serve("{}");
    let s: ReturnType<typeof captureStandaloneTools> | undefined;
    await withEnv(SCOPE, () => {
      s = captureStandaloneTools(registerGitguardianTools, { elicitation: true });
    });
    await configured(
      async () => {
        expect(await s?.tools.callJson("gitguardian_incident_set_status", valid)).toMatchObject({
          ok: false,
          error: expect.stringMatching(/https/),
        });
      },
      { GITGUARDIAN_API_URL: "http://gg.internal.example/v1" },
    );
    expect(s?.prompts).toEqual([]);
    expect(stub.calls).toEqual([]);
  });

  it("reads the raw incident BEFORE the POST and audits the four pre-state fields", async () => {
    const stub = serve((req) =>
      req.method === "POST"
        ? JSON.stringify(after)
        : JSON.stringify(
            plantedIncident({ status: "ASSIGNED", assignee_id: 7, ignore_reason: "low_risk" }),
          ),
    );
    let written: Awaited<ReturnType<typeof approvedStandaloneWrite>> | undefined;
    await configured(async () => {
      written = await approvedStandaloneWrite(
        registerGitguardianTools,
        SCOPE,
        "gitguardian_incident_set_status",
        valid,
      );
    });
    expect(stub.calls.map((c) => c.method)).toEqual(["GET", "POST"]);
    expect(stub.calls[0]?.url.startsWith(API)).toBe(true);
    const executed = written?.audit.find((e) => e.outcome === "executed");
    expect(executed?.detail["target"]).toEqual({ kind: "incident", value: "4242" });
    expect(executed?.detail["preState"]).toEqual({
      status: "ASSIGNED",
      secret_revoked: false,
      ignore_reason: "low_risk",
      assignee_id: 7,
    });
  });

  it("records assignee_id as null unless it is an integer, and as null when absent", async () => {
    serve((req) =>
      req.method === "POST"
        ? JSON.stringify(after)
        : JSON.stringify(plantedIncident({ assignee_id: "PLANT-NOT-AN-INT" })),
    );
    let written: Awaited<ReturnType<typeof approvedStandaloneWrite>> | undefined;
    await configured(async () => {
      written = await approvedStandaloneWrite(
        registerGitguardianTools,
        SCOPE,
        "gitguardian_incident_set_status",
        valid,
      );
    });
    const pre = written?.audit.find((e) => e.outcome === "executed")?.detail["preState"];
    expect(pre).toMatchObject({ assignee_id: null });
    expect(JSON.stringify(pre)).not.toContain("PLANT-");
  });

  it("records every pre-state field even when the incident has none of them", async () => {
    serve((req) => (req.method === "POST" ? JSON.stringify(after) : JSON.stringify({ id: 4242 })));
    let written: Awaited<ReturnType<typeof approvedStandaloneWrite>> | undefined;
    await configured(async () => {
      written = await approvedStandaloneWrite(
        registerGitguardianTools,
        SCOPE,
        "gitguardian_incident_set_status",
        valid,
      );
    });
    expect(written?.audit.find((e) => e.outcome === "executed")?.detail["preState"]).toEqual({
      status: null,
      secret_revoked: null,
      ignore_reason: null,
      assignee_id: null,
    });
  });

  it("records a mistyped status, secret_revoked and ignore_reason as null", async () => {
    serve((req) =>
      req.method === "POST"
        ? JSON.stringify(after)
        : JSON.stringify(
            plantedIncident({ status: 5, secret_revoked: "PLANT-X", ignore_reason: { a: 1 } }),
          ),
    );
    let written: Awaited<ReturnType<typeof approvedStandaloneWrite>> | undefined;
    await configured(async () => {
      written = await approvedStandaloneWrite(
        registerGitguardianTools,
        SCOPE,
        "gitguardian_incident_set_status",
        valid,
      );
    });
    const pre = written?.audit.find((e) => e.outcome === "executed")?.detail["preState"];
    expect(pre).toMatchObject({ status: null, secret_revoked: null, ignore_reason: null });
    expect(JSON.stringify(pre)).not.toContain("PLANT-");
  });

  it("caps a status string at 64 characters in the pre-state", async () => {
    serve((req) =>
      req.method === "POST"
        ? JSON.stringify(after)
        : JSON.stringify(plantedIncident({ status: "S".repeat(100) })),
    );
    let written: Awaited<ReturnType<typeof approvedStandaloneWrite>> | undefined;
    await configured(async () => {
      written = await approvedStandaloneWrite(
        registerGitguardianTools,
        SCOPE,
        "gitguardian_incident_set_status",
        valid,
      );
    });
    const pre = written?.audit.find((e) => e.outcome === "executed")?.detail["preState"] as {
      status: string;
    };
    expect(pre.status).toBe("S".repeat(64));
  });

  it("names the scopes in captureFailed when the pre-state read is a 403", async () => {
    serve((req) => (req.method === "GET" ? { status: 403, body: "{}" } : JSON.stringify(after)));
    let written: Awaited<ReturnType<typeof approvedStandaloneWrite>> | undefined;
    await configured(async () => {
      written = await approvedStandaloneWrite(
        registerGitguardianTools,
        SCOPE,
        "gitguardian_incident_set_status",
        valid,
      );
    });
    const pre = written?.audit.find((e) => e.outcome === "executed")?.detail["preState"] as {
      captureFailed: string;
    };
    expect(pre.captureFailed).toContain("incidents:read");
    expect(pre.captureFailed).toContain("incidents:write");
  });

  it("refuses a 3xx to the POST and does not follow it", async () => {
    const stub = serve((req) =>
      req.method === "GET"
        ? JSON.stringify(plantedIncident())
        : { status: 307, headers: { Location: "https://evil.test/steal" } },
    );
    await configured(async () => {
      await expect(
        approvedStandaloneWrite(
          registerGitguardianTools,
          SCOPE,
          "gitguardian_incident_set_status",
          valid,
        ),
      ).rejects.toThrow(/redirect/i);
    });
    expect(stub.calls.every((c) => !c.url.includes("evil.test"))).toBe(true);
  });
});
