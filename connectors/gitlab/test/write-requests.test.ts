import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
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
import { registerGitlabTools } from "../src/tools.ts";
import { BASE_ENV, ENC, PROJECT } from "./write-fixtures.ts";

let http: FetchStub | undefined;

function serve(reply: StubReply | ((req: RecordedRequest) => StubReply | undefined)): FetchStub {
  http?.restore();
  http = stubFetch(reply);
  return http;
}

beforeEach(() => {
  resetConnectorModeForTests();
  delete process.env[BASE_ENV];
  process.env["GITLAB_PAT"] = "glpat-test";
});

afterEach(() => {
  http?.restore();
  http = undefined;
  delete process.env["GITLAB_PAT"];
  delete process.env[BASE_ENV];
  resetConnectorModeForTests();
});

describe("gitlab branch, merge request create and update (gateway mode)", () => {
  let tools: CapturedTools;

  beforeEach(() => {
    setConnectorMode("gateway");
    tools = captureTools(registerGitlabTools);
  });

  async function request(name: string, args: Record<string, unknown>): Promise<RecordedRequest> {
    const stub = serve('{"iid":5}');
    await tools.call(name, { ...PROJECT, ...args });
    return stub.only;
  }

  it("branch_create POSTs branch then ref as query parameters, with no body", async () => {
    const req = await request("gitlab_branch_create", { branch: "feat/x", fromRef: "main" });
    expect(`${req.method} ${req.url}`).toBe(
      `POST ${ENC}/repository/branches?branch=feat%2Fx&ref=main`,
    );
    expect(req.body).toBeUndefined();
    expect(req.headers["private-token"]).toBe("glpat-test");
  });

  it("branch_create accepts a commit sha as fromRef", async () => {
    const sha = "0123456789abcdef0123456789abcdef01234567";
    const req = await request("gitlab_branch_create", { branch: "b", fromRef: sha });
    expect(req.url).toBe(`${ENC}/repository/branches?branch=b&ref=${sha}`);
  });

  it("branch_create refuses names GitLab would reject or that smuggle syntax, before any request", async () => {
    const stub = serve("{}");
    for (const bad of ["a b", "-x", "a..b", "a\u0001b", "a\nb", "", "x".repeat(256)]) {
      await expect(
        tools.call("gitlab_branch_create", { ...PROJECT, branch: bad, fromRef: "main" }),
      ).rejects.toThrow();
      await expect(
        tools.call("gitlab_branch_create", { ...PROJECT, branch: "ok", fromRef: bad }),
      ).rejects.toThrow();
    }
    expect(stub.calls).toEqual([]);
  });

  it("branch_create refuses a query-hostile branch name instead of encoding it", async () => {
    const stub = serve("{}");
    await expect(
      tools.call("gitlab_branch_create", { ...PROJECT, branch: "a&b=c", fromRef: "main" }),
    ).rejects.toThrow();
    expect(stub.calls).toEqual([]);
  });

  it("mr_create POSTs exactly the documented fields, absent keys absent", async () => {
    const req = await request("gitlab_mr_create", {
      sourceBranch: "feat/x",
      targetBranch: "main",
      title: "Add x",
    });
    expect(`${req.method} ${req.url}`).toBe(`POST ${ENC}/merge_requests`);
    expect(JSON.parse(req.body ?? "null")).toEqual({
      source_branch: "feat/x",
      target_branch: "main",
      title: "Add x",
    });
    expect(req.headers["content-type"]).toBe("application/json");
  });

  const MARKDOWN = "Ping @channel\n/close\n![](https://x/y.png)\n";

  it("mr_create sends title and description byte-identical", async () => {
    const req = await request("gitlab_mr_create", {
      sourceBranch: "a",
      targetBranch: "b",
      title: "Fix @channel /close",
      description: MARKDOWN,
    });
    const sent = JSON.parse(req.body ?? "null") as Record<string, string>;
    expect(sent["description"]).toBe(MARKDOWN);
    expect(sent["title"]).toBe("Fix @channel /close");
    expect(Object.keys(sent).sort((a, b) => a.localeCompare(b))).toEqual([
      "description",
      "source_branch",
      "target_branch",
      "title",
    ]);
  });

  it("mr_create encodes a nested project path and honours a base override without doubling", async () => {
    process.env[BASE_ENV] = "https://git.example.com/api/v4/";
    const stub = serve("{}");
    await tools.call("gitlab_mr_create", {
      projectPath: "group/sub/repo",
      sourceBranch: "a",
      targetBranch: "b",
      title: "t",
    });
    expect(stub.only.url).toBe(
      "https://git.example.com/api/v4/projects/group%2Fsub%2Frepo/merge_requests",
    );
  });

  it("mr_create refuses an empty title or an over-long description before any request", async () => {
    const stub = serve("{}");
    for (const bad of [
      { title: "" },
      { title: "x".repeat(256) },
      { description: "x".repeat(65_001) },
    ]) {
      await expect(
        tools.call("gitlab_mr_create", {
          ...PROJECT,
          sourceBranch: "a",
          targetBranch: "b",
          title: "t",
          ...bad,
        }),
      ).rejects.toThrow();
    }
    expect(stub.calls).toEqual([]);
  });

  it("mr_update PUTs only the keys given, and never state_event", async () => {
    const req = await request("gitlab_mr_update", { mergeRequestIid: 4, title: "New" });
    expect(`${req.method} ${req.url}`).toBe(`PUT ${ENC}/merge_requests/4`);
    expect(JSON.parse(req.body ?? "null")).toEqual({ title: "New" });
    const all = await request("gitlab_mr_update", {
      mergeRequestIid: 4,
      title: "t",
      description: MARKDOWN,
      targetBranch: "develop",
      stateEvent: "close",
    });
    const sent = JSON.parse(all.body ?? "null") as Record<string, unknown>;
    expect(sent).toEqual({ title: "t", description: MARKDOWN, target_branch: "develop" });
    expect("state_event" in sent).toBe(false);
  });

  it("mr_update with none of title, description, targetBranch is refused before any request", async () => {
    const stub = serve("{}");
    await expect(
      tools.call("gitlab_mr_update", { ...PROJECT, mergeRequestIid: 4 }),
    ).rejects.toThrow("at least one of title, description, targetBranch");
    expect(stub.calls).toEqual([]);
  });

  it("mr_update registers a plain object schema that lists its fields", () => {
    const schema = tools.get("gitlab_mr_update").schema as { shape?: Record<string, unknown> };
    expect(Object.keys(schema.shape ?? {}).sort((a, b) => a.localeCompare(b))).toEqual([
      "description",
      "mergeRequestIid",
      "projectPath",
      "targetBranch",
      "title",
    ]);
  });

  it("sends nothing at all when GITLAB_PAT is missing", async () => {
    delete process.env["GITLAB_PAT"];
    const stub = serve("{}");
    for (const [name, args] of [
      ["gitlab_branch_create", { branch: "b", fromRef: "main" }],
      ["gitlab_mr_create", { sourceBranch: "a", targetBranch: "b", title: "t" }],
      ["gitlab_mr_update", { mergeRequestIid: 1, title: "t" }],
    ] as const) {
      await expect(tools.call(name, { ...PROJECT, ...args })).rejects.toThrow("GITLAB_PAT");
    }
    expect(stub.calls).toEqual([]);
  });
});

describe("gitlab mr_update (standalone mode)", () => {
  let auditDir: string;
  let auditLog: string;

  beforeEach(() => {
    setConnectorMode("standalone");
    auditDir = mkdtempSync(join(tmpdir(), "nimbus-gitlab-audit-"));
    auditLog = join(auditDir, "audit.jsonl");
  });

  afterEach(() => {
    rmSync(auditDir, { recursive: true, force: true });
  });

  async function standalone(): Promise<CapturedTools> {
    let tools: CapturedTools | undefined;
    await withEnv(
      {
        NIMBUS_MCP_GITLAB_WRITE_SCOPE: "repo:group/repo",
        NIMBUS_MCP_AUDIT_LOG: auditLog,
        NIMBUS_MCP_WRITE_BUDGET: undefined,
      },
      () => {
        tools = captureStandaloneTools(registerGitlabTools, { elicitation: true }).tools;
      },
    );
    if (tools === undefined) throw new Error("registration did not run");
    return tools;
  }

  it("captures the merge request's title, description and target BEFORE the PUT", async () => {
    const tools = await standalone();
    const mr = JSON.stringify({
      title: "Old",
      description: "old text",
      target_branch: "main",
      other: 1,
    });
    const stub = serve((req) => (req.method === "GET" ? mr : "{}"));
    await tools.call("gitlab_mr_update", { ...PROJECT, mergeRequestIid: 4, title: "New" });
    expect(stub.calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      `GET ${ENC}/merge_requests/4`,
      `PUT ${ENC}/merge_requests/4`,
    ]);
    const executed = readFileSync(auditLog, "utf8")
      .trim()
      .split("\n")
      .map(
        (l) =>
          (JSON.parse(l) as { entry: { outcome: string; detail: Record<string, unknown> } }).entry,
      )
      .find((e) => e.outcome === "executed");
    expect(executed?.detail["preState"]).toEqual({
      title: "Old",
      description: "old text",
      target_branch: "main",
    });
  });
});
