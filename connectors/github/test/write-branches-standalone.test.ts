// Branch and ref tools outside the gateway.

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type CapturedTools,
  captureStandaloneTools,
  type FetchStub,
  type RecordedRequest,
  type StubReply,
  stubFetch,
  withEnv,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { registerGithubTools } from "../src/tools.ts";
import { API, log, REPO_ARGS } from "./write-fixtures.ts";

let http: FetchStub | undefined;

function serve(reply: StubReply | ((req: RecordedRequest) => StubReply | undefined)): FetchStub {
  http?.restore();
  http = stubFetch(reply);
  return http;
}

beforeEach(() => {
  resetConnectorModeForTests();
});

afterEach(() => {
  http?.restore();
  http = undefined;
  resetConnectorModeForTests();
});

describe("github branch delete (standalone mode)", () => {
  let auditDir: string;
  let auditLog: string;

  beforeEach(() => {
    setConnectorMode("standalone");
    auditDir = mkdtempSync(join(tmpdir(), "nimbus-github-audit-"));
    auditLog = join(auditDir, "audit.jsonl");
  });

  afterEach(() => {
    rmSync(auditDir, { recursive: true, force: true });
  });

  /** Register for a client that can prompt, with acme/api in scope and the audit log on. */
  async function standalone(): Promise<CapturedTools> {
    let tools: CapturedTools | undefined;
    await withEnv(
      {
        NIMBUS_MCP_GITHUB_WRITE_SCOPE: "repo:acme/api",
        NIMBUS_MCP_AUDIT_LOG: auditLog,
        NIMBUS_MCP_WRITE_BUDGET: undefined,
      },
      () => {
        tools = captureStandaloneTools(registerGithubTools, { elicitation: true }).tools;
      },
    );
    if (tools === undefined) throw new Error("registration did not run");
    return tools;
  }

  /** The `detail` of the audit entry the connector recorded with `outcome`. */
  function audited(outcome: string): Record<string, unknown> | undefined {
    return readFileSync(auditLog, "utf8")
      .trim()
      .split("\n")
      .map(
        (l) =>
          (JSON.parse(l) as { entry: { outcome: string; detail: Record<string, unknown> } }).entry,
      )
      .find((e) => e.outcome === outcome)?.detail;
  }

  it("captures the ref's SHA before deleting it, so the branch can be recreated", async () => {
    const tools = await standalone();
    const ref = '{"ref":"refs/heads/feature/x","object":{"sha":"abc123"}}';
    const stub = serve((req) => (req.method === "GET" ? ref : { status: 204, body: "" }));
    await withEnv({ GITHUB_PAT: "ghp_test" }, async () => {
      expect(
        await tools.callJson("github_branch_delete", {
          owner: "acme",
          repo: "api",
          branch: "feature/x",
        }),
      ).toEqual({ ok: true, deleted: "heads/feature/x" });
    });
    // The read of the ref comes first, then the delete — both on the encoded ref.
    expect(stub.calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      `GET ${API}/repos/acme/api/git/ref/heads%2Ffeature%2Fx`,
      `DELETE ${API}/repos/acme/api/git/refs/heads%2Ffeature%2Fx`,
    ]);
    expect(audited("executed")?.["preState"]).toEqual({
      ref: "heads/feature/x",
      resolved: true,
      sha: JSON.parse(ref) as unknown,
    });
  });

  it("records an unresolved ref when the lookup fails, and still deletes as approved", async () => {
    const tools = await standalone();
    serve((req) =>
      req.method === "GET"
        ? { status: 404, body: '{"message":"Not Found"}' }
        : { status: 204, body: "" },
    );
    await withEnv({ GITHUB_PAT: "ghp_test" }, async () => {
      await tools.call("github_branch_delete", { owner: "acme", repo: "api", branch: "gone" });
    });
    expect(audited("executed")?.["preState"]).toEqual({
      ref: "heads/gone",
      resolved: false,
      sha: { message: "Not Found" },
    });
  });

  it("refuses a branch delete outside the write scope, without reading or deleting", async () => {
    const tools = await standalone();
    const stub = serve("{}");
    await withEnv({ GITHUB_PAT: "ghp_test" }, async () => {
      expect(
        await tools.callJson("github_branch_delete", { owner: "other", repo: "api", branch: "x" }),
      ).toEqual({
        ok: false,
        error: "out of scope: repo:other/api is not in NIMBUS_MCP_GITHUB_WRITE_SCOPE",
      });
    });
    expect(stub.calls).toEqual([]);
  });
});

describe("github branch create / pr update (standalone mode)", () => {
  let auditDir: string;
  let auditLog: string;

  beforeEach(() => {
    setConnectorMode("standalone");
    auditDir = mkdtempSync(join(tmpdir(), "nimbus-github-audit-"));
    auditLog = join(auditDir, "audit.jsonl");
  });

  afterEach(() => {
    rmSync(auditDir, { recursive: true, force: true });
  });

  async function standalone(elicitation = true): Promise<CapturedTools> {
    let tools: CapturedTools | undefined;
    await withEnv(
      {
        NIMBUS_MCP_GITHUB_WRITE_SCOPE: "repo:acme/api",
        NIMBUS_MCP_AUDIT_LOG: auditLog,
        NIMBUS_MCP_WRITE_BUDGET: undefined,
      },
      () => {
        tools = captureStandaloneTools(registerGithubTools, { elicitation }).tools;
      },
    );
    if (tools === undefined) throw new Error("registration did not run");
    return tools;
  }

  function audited(outcome: string): Record<string, unknown> | undefined {
    return readFileSync(auditLog, "utf8")
      .trim()
      .split("\n")
      .map(
        (l) =>
          (JSON.parse(l) as { entry: { outcome: string; detail: Record<string, unknown> } }).entry,
      )
      .find((e) => e.outcome === outcome)?.detail;
  }

  it("captures the PR's title, body and base BEFORE the PATCH", async () => {
    const tools = await standalone();
    const pr = JSON.stringify({ title: "Old", body: "old body", base: { ref: "main" }, extra: 1 });
    const stub = serve((req) => (req.method === "GET" ? pr : '{"number":9}'));
    await withEnv({ GITHUB_PAT: "ghp_test" }, async () => {
      await tools.call("github_pr_update", { ...REPO_ARGS, pullNumber: 9, title: "New" });
    });
    expect(log(stub)).toEqual([
      `GET ${API}/repos/acme/api/pulls/9`,
      `PATCH ${API}/repos/acme/api/pulls/9`,
    ]);
    expect(audited("executed")?.["preState"]).toEqual({
      title: "Old",
      body: "old body",
      base: "main",
    });
  });

  it("is out of scope for another repo, with no read and no write", async () => {
    const tools = await standalone();
    const stub = serve("{}");
    await withEnv({ GITHUB_PAT: "ghp_test" }, async () => {
      expect(
        await tools.callJson("github_pr_update", {
          owner: "other",
          repo: "api",
          pullNumber: 1,
          title: "t",
        }),
      ).toEqual({
        ok: false,
        error: "out of scope: repo:other/api is not in NIMBUS_MCP_GITHUB_WRITE_SCOPE",
      });
    });
    expect(stub.calls).toEqual([]);
  });

  it("registers github_ref_get as a read and the writes only for a client that can prompt", async () => {
    const writes = ["github_branch_create", "github_pr_create", "github_pr_update"];
    const legacy = (await standalone(false)).names();
    expect(legacy).toContain("github_ref_get");
    for (const w of writes) {
      expect(legacy).not.toContain(w);
    }
    const capable = (await standalone(true)).names();
    for (const w of writes) {
      expect(capable).toContain(w);
    }
  });
});
