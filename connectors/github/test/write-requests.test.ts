import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  type CapturedTools,
  captureTools,
  type FetchStub,
  type RecordedRequest,
  type StubReply,
  stubFetch,
  withEnv,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { registerGithubTools } from "../src/tools.ts";
import { API } from "./write-fixtures.ts";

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

describe("github write requests (gateway mode)", () => {
  let tools: CapturedTools;

  beforeEach(() => {
    setConnectorMode("gateway");
    tools = captureTools(registerGithubTools);
  });

  /** Call `name` with a PAT set; return the one request it made. */
  async function request(name: string, args: Record<string, unknown>): Promise<RecordedRequest> {
    const stub = serve('{"merged":true}');
    await withEnv({ GITHUB_PAT: "ghp_test" }, async () => {
      await tools.call(name, args);
    });
    return stub.only;
  }

  it("pr_merge PUTs an empty body when no merge options are given", async () => {
    const req = await request("github_pr_merge", { owner: "acme", repo: "api", pullNumber: 7 });
    expect(`${req.method} ${req.url}`).toBe(`PUT ${API}/repos/acme/api/pulls/7/merge`);
    expect(JSON.parse(req.body ?? "null")).toEqual({});
    expect(req.headers["authorization"]).toBe("Bearer ghp_test");
  });

  it("pr_merge sends the merge method and commit title it is given", async () => {
    const req = await request("github_pr_merge", {
      owner: "acme",
      repo: "api",
      pullNumber: 7,
      mergeMethod: "squash",
      commitTitle: "Ship it (#7)",
    });
    expect(JSON.parse(req.body ?? "null")).toEqual({
      merge_method: "squash",
      commit_title: "Ship it (#7)",
    });
  });

  it("pr_merge leaves out an empty commit title rather than sending one", async () => {
    const req = await request("github_pr_merge", {
      owner: "acme",
      repo: "api",
      pullNumber: 7,
      mergeMethod: "rebase",
      commitTitle: "",
    });
    expect(JSON.parse(req.body ?? "null")).toEqual({ merge_method: "rebase" });
  });

  const HEAD_SHA = "0123456789abcdef0123456789abcdef01234567";

  it("pr_merge sends sha as the API's sha parameter, with the other options, only when given", async () => {
    const withSha = await request("github_pr_merge", {
      owner: "acme",
      repo: "api",
      pullNumber: 7,
      mergeMethod: "squash",
      sha: HEAD_SHA,
    });
    expect(`${withSha.method} ${withSha.url}`).toBe(`PUT ${API}/repos/acme/api/pulls/7/merge`);
    expect(JSON.parse(withSha.body ?? "null")).toEqual({ merge_method: "squash", sha: HEAD_SHA });
    const without = await request("github_pr_merge", { owner: "acme", repo: "api", pullNumber: 7 });
    expect(JSON.parse(without.body ?? "null")).toEqual({});
    expect(without.body).not.toContain("sha");
  });

  it("pr_merge maps GitHub's 409 head mismatch to a clear error naming the approved sha", async () => {
    serve({
      status: 409,
      body: '{"message":"Head branch was modified. Review and try the merge again."}',
    });
    await withEnv({ GITHUB_PAT: "ghp_test" }, async () => {
      await expect(
        tools.call("github_pr_merge", { owner: "acme", repo: "api", pullNumber: 7, sha: HEAD_SHA }),
      ).rejects.toThrow(
        new RegExp(
          `GitHub 409: the pull request head is no longer the approved ${HEAD_SHA}; nothing was merged`,
        ),
      );
    });
  });

  it("a 409 without a sha keeps the generic error, and other failures are unchanged", async () => {
    serve({ status: 409, body: "conflict" });
    await withEnv({ GITHUB_PAT: "ghp_test" }, async () => {
      await expect(
        tools.call("github_pr_merge", { owner: "acme", repo: "api", pullNumber: 7 }),
      ).rejects.toThrow("GitHub 409: conflict");
    });
    serve({ status: 405, body: "not mergeable" });
    await withEnv({ GITHUB_PAT: "ghp_test" }, async () => {
      await expect(
        tools.call("github_pr_merge", { owner: "acme", repo: "api", pullNumber: 7, sha: HEAD_SHA }),
      ).rejects.toThrow("GitHub 405: not mergeable");
    });
  });

  it("pr_merge refuses a sha that is not 40 lowercase hex, before any request", async () => {
    const stub = serve("{}");
    await withEnv({ GITHUB_PAT: "ghp_test" }, async () => {
      for (const sha of [
        "abc",
        HEAD_SHA.toUpperCase(),
        `${HEAD_SHA}0`,
        HEAD_SHA.slice(1),
        `${HEAD_SHA.slice(0, 39)}g`,
        "main",
        "",
        ` ${HEAD_SHA}`,
      ]) {
        await expect(
          tools.call("github_pr_merge", { owner: "acme", repo: "api", pullNumber: 7, sha }),
        ).rejects.toThrow();
      }
    });
    expect(stub.calls).toEqual([]);
  });
});

describe("github issue writes (gateway mode)", () => {
  let tools: CapturedTools;

  beforeEach(() => {
    setConnectorMode("gateway");
    tools = captureTools(registerGithubTools);
  });

  afterEach(() => {
    delete process.env["GITHUB_API_BASE_URL"];
  });

  async function request(name: string, args: Record<string, unknown>): Promise<RecordedRequest> {
    const stub = serve('{"id":1}');
    await withEnv({ GITHUB_PAT: "ghp_test" }, async () => {
      await tools.call(name, args);
    });
    return stub.only;
  }

  const ISSUE = { owner: "acme", repo: "api", issueNumber: 12 };

  it("issue_comment_create POSTs the body to the issue's comments", async () => {
    const req = await request("github_issue_comment_create", { ...ISSUE, body: "LGTM" });
    expect(`${req.method} ${req.url}`).toBe(`POST ${API}/repos/acme/api/issues/12/comments`);
    expect(JSON.parse(req.body ?? "null")).toEqual({ body: "LGTM" });
    expect(req.headers["authorization"]).toBe("Bearer ghp_test");
    expect(req.headers["content-type"]).toBe("application/json");
  });

  it("issue_labels_add POSTs the labels to the add endpoint, never a replace or delete", async () => {
    const req = await request("github_issue_labels_add", { ...ISSUE, labels: ["bug", "p1"] });
    expect(`${req.method} ${req.url}`).toBe(`POST ${API}/repos/acme/api/issues/12/labels`);
    expect(JSON.parse(req.body ?? "null")).toEqual({ labels: ["bug", "p1"] });
  });

  it("issue_assignees_add POSTs the assignees", async () => {
    const req = await request("github_issue_assignees_add", { ...ISSUE, assignees: ["octo"] });
    expect(`${req.method} ${req.url}`).toBe(`POST ${API}/repos/acme/api/issues/12/assignees`);
    expect(JSON.parse(req.body ?? "null")).toEqual({ assignees: ["octo"] });
  });

  it("issue_state_set PATCHes the state", async () => {
    const req = await request("github_issue_state_set", { ...ISSUE, state: "closed" });
    expect(`${req.method} ${req.url}`).toBe(`PATCH ${API}/repos/acme/api/issues/12`);
    expect(JSON.parse(req.body ?? "null")).toEqual({ state: "closed" });
  });

  it("rejects out-of-range arguments before any request", async () => {
    const stub = serve("{}");
    await withEnv({ GITHUB_PAT: "ghp_test" }, async () => {
      for (const [name, args] of [
        ["github_issue_comment_create", { ...ISSUE, body: "" }],
        ["github_issue_comment_create", { ...ISSUE, body: "x".repeat(65_001) }],
        ["github_issue_comment_create", { ...ISSUE, issueNumber: 0, body: "x" }],
        ["github_issue_labels_add", { ...ISSUE, labels: [] }],
        ["github_issue_labels_add", { ...ISSUE, labels: [""] }],
        ["github_issue_assignees_add", { ...ISSUE, assignees: [] }],
        ["github_issue_assignees_add", { ...ISSUE, assignees: Array(11).fill("a") }],
        ["github_issue_state_set", { ...ISSUE, state: "merged" }],
      ] as const) {
        await expect(tools.call(name, args)).rejects.toThrow();
      }
    });
    expect(stub.calls).toEqual([]);
  });

  it("sends the request to a GitHub Enterprise Server base without doubling its prefix", async () => {
    process.env["GITHUB_API_BASE_URL"] = "https://ghe.example.com/api/v3";
    const req = await request("github_issue_comment_create", { ...ISSUE, body: "hi" });
    expect(req.url).toBe("https://ghe.example.com/api/v3/repos/acme/api/issues/12/comments");
    const list = serve("[]");
    await withEnv({ GITHUB_PAT: "ghp_test" }, async () => {
      await tools.call("github_pr_list", { owner: "acme", repo: "api" });
    });
    expect(list.only.url).toBe(
      "https://ghe.example.com/api/v3/repos/acme/api/pulls?state=open&per_page=30&sort=updated&direction=desc",
    );
  });
});
