// Opening and editing pull requests, and repository names that would change the path.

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
import { API, REPO_ARGS } from "./write-fixtures.ts";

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

describe("github pr create / update (gateway mode)", () => {
  let tools: CapturedTools;

  beforeEach(() => {
    setConnectorMode("gateway");
    tools = captureTools(registerGithubTools);
  });

  async function request(name: string, args: Record<string, unknown>): Promise<RecordedRequest> {
    const stub = serve('{"number":9}');
    await withEnv({ GITHUB_PAT: "ghp_test" }, async () => {
      await tools.call(name, args);
    });
    return stub.only;
  }

  const MARKDOWN = "Ping @channel\n/close\n![](https://x/y.png)\n";

  it("pr_create POSTs head, base and title, with absent keys absent", async () => {
    const req = await request("github_pr_create", {
      ...REPO_ARGS,
      head: "feat/x",
      base: "main",
      title: "Add x",
    });
    expect(`${req.method} ${req.url}`).toBe(`POST ${API}/repos/acme/api/pulls`);
    expect(JSON.parse(req.body ?? "null")).toEqual({
      head: "feat/x",
      base: "main",
      title: "Add x",
    });
    expect(req.headers["content-type"]).toBe("application/json");
  });

  it("pr_create sends draft:false when given and a cross-repo head as given", async () => {
    const req = await request("github_pr_create", {
      ...REPO_ARGS,
      head: "fork:feat/x",
      base: "main",
      title: "t",
      draft: false,
    });
    expect(JSON.parse(req.body ?? "null")).toEqual({
      head: "fork:feat/x",
      base: "main",
      title: "t",
      draft: false,
    });
  });

  it("pr_create sends title and body byte-identical, mentions and quick actions included", async () => {
    const req = await request("github_pr_create", {
      ...REPO_ARGS,
      head: "h",
      base: "b",
      title: "Fix @channel /close",
      body: MARKDOWN,
    });
    const sent = JSON.parse(req.body ?? "null") as { title: string; body: string };
    expect(sent.body).toBe(MARKDOWN);
    expect(sent.title).toBe("Fix @channel /close");
  });

  it("pr_create refuses an empty title or an over-long title or body before any request", async () => {
    const stub = serve("{}");
    await withEnv({ GITHUB_PAT: "ghp_test" }, async () => {
      for (const bad of [{ title: "" }, { title: "x".repeat(257) }, { body: "x".repeat(65_001) }]) {
        await expect(
          tools.call("github_pr_create", {
            ...REPO_ARGS,
            head: "h",
            base: "b",
            title: "t",
            ...bad,
          }),
        ).rejects.toThrow();
      }
    });
    expect(stub.calls).toEqual([]);
  });

  it("pr_update PATCHes only the keys it is given, and never state", async () => {
    const req = await request("github_pr_update", {
      ...REPO_ARGS,
      pullNumber: 9,
      title: "New title",
    });
    expect(`${req.method} ${req.url}`).toBe(`PATCH ${API}/repos/acme/api/pulls/9`);
    expect(JSON.parse(req.body ?? "null")).toEqual({ title: "New title" });
    const all = await request("github_pr_update", {
      ...REPO_ARGS,
      pullNumber: 9,
      title: "t",
      body: MARKDOWN,
      base: "develop",
      state: "closed",
    });
    const sent = JSON.parse(all.body ?? "null") as Record<string, unknown>;
    expect(sent).toEqual({ title: "t", body: MARKDOWN, base: "develop" });
    expect("state" in sent).toBe(false);
  });

  it("pr_update with none of title, body, base is refused before any request", async () => {
    const stub = serve("{}");
    await withEnv({ GITHUB_PAT: "ghp_test" }, async () => {
      await expect(tools.call("github_pr_update", { ...REPO_ARGS, pullNumber: 9 })).rejects.toThrow(
        "at least one of title, body, base",
      );
    });
    expect(stub.calls).toEqual([]);
  });

  it("pr_update registers a plain object schema that lists its fields", () => {
    const schema = tools.get("github_pr_update").schema as { shape?: Record<string, unknown> };
    expect(Object.keys(schema.shape ?? {}).sort((a, b) => a.localeCompare(b))).toEqual([
      "base",
      "body",
      "owner",
      "pullNumber",
      "repo",
      "title",
    ]);
  });

  it("pr_update refuses pullNumber 0", async () => {
    const stub = serve("{}");
    await withEnv({ GITHUB_PAT: "ghp_test" }, async () => {
      await expect(
        tools.call("github_pr_update", { ...REPO_ARGS, pullNumber: 0, title: "t" }),
      ).rejects.toThrow();
    });
    expect(stub.calls).toEqual([]);
  });
});

describe("github owner and repo (path confusion)", () => {
  let tools: CapturedTools;

  beforeEach(() => {
    setConnectorMode("gateway");
    tools = captureTools(registerGithubTools);
  });

  it("refuses dot segments, slashes and odd characters before any request", async () => {
    const stub = serve("{}");
    await withEnv({ GITHUB_PAT: "ghp_test" }, async () => {
      for (const bad of [
        ".",
        "..",
        "a/b",
        "a b",
        "a?b",
        "a%2fb",
        "",
        "x".repeat(101),
        "a\u{200b}b",
      ]) {
        await expect(tools.call("github_repo_get", { owner: bad, repo: "r" })).rejects.toThrow();
        await expect(tools.call("github_repo_get", { owner: "o", repo: bad })).rejects.toThrow();
        await expect(
          tools.call("github_pr_update", { owner: bad, repo: "r", pullNumber: 1, title: "t" }),
        ).rejects.toThrow();
      }
    });
    expect(stub.calls).toEqual([]);
  });

  it("still accepts ordinary names, dots and underscores", async () => {
    const stub = serve("{}");
    await withEnv({ GITHUB_PAT: "ghp_test" }, async () => {
      await tools.call("github_repo_get", { owner: "my-org", repo: "my_repo.js" });
    });
    expect(stub.only.url).toBe(`${API}/repos/my-org/my_repo.js`);
  });
});
