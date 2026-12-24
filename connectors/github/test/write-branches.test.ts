// Branch and ref tools: create, read and delete.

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
import { API, log, REPO_ARGS, SHA } from "./write-fixtures.ts";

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
const SHA2 = "fedcba9876543210fedcba9876543210fedcba98";
const COMMITS = `${API}/repos/acme/api/commits`;

/** A reply table keyed `"METHOD url"`; any other request is a failing "unexpected request". */
function table(rows: Record<string, StubReply>): (req: RecordedRequest) => StubReply | undefined {
  return (req) => rows[`${req.method} ${req.url}`];
}

describe("github branch create / ref get (gateway mode)", () => {
  let tools: CapturedTools;

  beforeEach(() => {
    setConnectorMode("gateway");
    tools = captureTools(registerGithubTools);
  });

  afterEach(() => {
    delete process.env["GITHUB_API_BASE_URL"];
  });

  async function run<T>(fn: () => Promise<T>): Promise<T> {
    return withEnv({ GITHUB_PAT: "ghp_test" }, fn);
  }

  it("resolves a branch name, then POSTs the new ref at that commit", async () => {
    const stub = serve(
      table({
        [`GET ${COMMITS}/refs/heads/main`]: SHA,
        [`POST ${API}/repos/acme/api/git/refs`]: {
          status: 201,
          body: '{"ref":"refs/heads/feat/x"}',
        },
      }),
    );
    const out = await run(() =>
      tools.callJson("github_branch_create", {
        ...REPO_ARGS,
        branch: "feat/x",
        fromRef: "main",
      }),
    );
    expect(out).toEqual({ ok: true, ref: "refs/heads/feat/x", sha: SHA, fromRef: "main" });
    expect(log(stub)).toEqual([
      `GET ${COMMITS}/refs/heads/main`,
      `POST ${API}/repos/acme/api/git/refs`,
    ]);
    expect(stub.calls[0]?.headers["accept"]).toBe("application/vnd.github.sha");
    expect(stub.calls[0]?.headers["authorization"]).toBe("Bearer ghp_test");
    expect(JSON.parse(stub.calls[1]?.body ?? "null")).toEqual({
      ref: "refs/heads/feat/x",
      sha: SHA,
    });
  });

  it("falls back from heads to tags on a 404 only, and trims the sha body", async () => {
    const stub = serve(
      table({
        [`GET ${COMMITS}/refs/heads/v1`]: { status: 404, body: '{"message":"No commit found"}' },
        [`GET ${COMMITS}/refs/tags/v1`]: `${SHA}\n`,
        [`POST ${API}/repos/acme/api/git/refs`]: { status: 201, body: "{}" },
      }),
    );
    const out = await run(() =>
      tools.callJson("github_branch_create", { ...REPO_ARGS, branch: "rel", fromRef: "v1" }),
    );
    expect((out as { sha: string }).sha).toBe(SHA);
    expect(log(stub).slice(0, 2)).toEqual([
      `GET ${COMMITS}/refs/heads/v1`,
      `GET ${COMMITS}/refs/tags/v1`,
    ]);
  });

  it("a bare tag name resolves via refs/tags after the branch candidate answers 422", async () => {
    const stub = serve(
      table({
        [`GET ${COMMITS}/refs/heads/v2.45.0`]: {
          status: 422,
          body: '{"message":"No commit found for SHA: v2.45.0"}',
        },
        [`GET ${COMMITS}/refs/tags/v2.45.0`]: SHA,
        [`POST ${API}/repos/acme/api/git/refs`]: { status: 201, body: "{}" },
      }),
    );
    const out = await run(() =>
      tools.callJson("github_branch_create", { ...REPO_ARGS, branch: "rel", fromRef: "v2.45.0" }),
    );
    expect((out as { sha: string }).sha).toBe(SHA);
    expect(log(stub).slice(0, 2)).toEqual([
      `GET ${COMMITS}/refs/heads/v2.45.0`,
      `GET ${COMMITS}/refs/tags/v2.45.0`,
    ]);
  });

  it("a tags/ prefixed ref resolves as refs/tags/", async () => {
    const stub = serve(
      table({
        [`GET ${COMMITS}/refs/tags/v2.45.0`]: SHA,
        [`POST ${API}/repos/acme/api/git/refs`]: { status: 201, body: "{}" },
      }),
    );
    const out = await run(() =>
      tools.callJson("github_branch_create", {
        ...REPO_ARGS,
        branch: "rel",
        fromRef: "tags/v2.45.0",
      }),
    );
    expect((out as { sha: string }).sha).toBe(SHA);
    expect(log(stub)[0]).toBe(`GET ${COMMITS}/refs/tags/v2.45.0`);
  });

  it("a missing ref (422 on both candidates) gives the not-found error", async () => {
    const miss = { status: 422, body: '{"message":"No commit found for SHA: nope"}' };
    serve(
      table({
        [`GET ${COMMITS}/refs/heads/nope`]: miss,
        [`GET ${COMMITS}/refs/tags/nope`]: miss,
      }),
    );
    await run(async () => {
      await expect(
        tools.call("github_branch_create", { ...REPO_ARGS, branch: "b", fromRef: "nope" }),
      ).rejects.toThrow('ref "nope" not found');
    });
  });

  it("a 422 with another message is a real error, not a not-found", async () => {
    const stub = serve(
      table({
        [`GET ${COMMITS}/refs/heads/main`]: {
          status: 422,
          body: '{"message":"Validation Failed"}',
        },
      }),
    );
    await run(async () => {
      await expect(
        tools.call("github_branch_create", { ...REPO_ARGS, branch: "b", fromRef: "main" }),
      ).rejects.toThrow("422");
    });
    expect(stub.calls).toHaveLength(1);
  });

  it("does not fall through to tags on a non-404 error", async () => {
    const stub = serve(
      table({ [`GET ${COMMITS}/refs/heads/main`]: { status: 500, body: "boom" } }),
    );
    await run(async () => {
      await expect(
        tools.call("github_branch_create", { ...REPO_ARGS, branch: "b", fromRef: "main" }),
      ).rejects.toThrow("500");
    });
    expect(stub.calls).toHaveLength(1);
  });

  it("a heads/ or tags/ prefixed ref is one GET, never retried under the other kind", async () => {
    const stub = serve(
      table({ [`GET ${COMMITS}/refs/heads/feat/a`]: { status: 404, body: '{"message":"nope"}' } }),
    );
    await run(async () => {
      await expect(
        tools.call("github_branch_create", { ...REPO_ARGS, branch: "b", fromRef: "heads/feat/a" }),
      ).rejects.toThrow("404");
    });
    expect(log(stub)).toEqual([`GET ${COMMITS}/refs/heads/feat/a`]);
  });

  it("a 40-hex fromRef is used as given, with no lookup", async () => {
    const stub = serve({ status: 201, body: "{}" });
    await run(() =>
      tools.call("github_branch_create", { ...REPO_ARGS, branch: "b", fromRef: SHA }),
    );
    expect(log(stub)).toEqual([`POST ${API}/repos/acme/api/git/refs`]);
    expect(JSON.parse(stub.only.body ?? "null")).toEqual({ ref: "refs/heads/b", sha: SHA });
  });

  it("refuses a lookup body that is not a 40-hex sha, and sends no POST", async () => {
    // A sign-in page is named as one; any other body fails the sha check. Neither reaches the POST.
    for (const [body, said] of [
      ["oops, no such ref", /sha/i],
      ["<html>oops</html>", /answered with an HTML page/],
    ] as const) {
      const stub = serve(table({ [`GET ${COMMITS}/refs/heads/main`]: body }));
      await run(async () => {
        await expect(
          tools.call("github_branch_create", { ...REPO_ARGS, branch: "b", fromRef: "main" }),
        ).rejects.toThrow(said);
      });
      expect(stub.calls).toHaveLength(1);
    }
  });

  it("surfaces the 422 body when GitHub refuses the ref", async () => {
    serve(
      table({
        [`GET ${COMMITS}/refs/heads/main`]: SHA,
        [`POST ${API}/repos/acme/api/git/refs`]: {
          status: 422,
          body: '{"message":"Reference already exists"}',
        },
      }),
    );
    await run(async () => {
      await expect(
        tools.call("github_branch_create", { ...REPO_ARGS, branch: "b", fromRef: "main" }),
      ).rejects.toThrow("Reference already exists");
    });
  });

  it("expectedSha: a mismatch throws BEFORE any POST, a match proceeds", async () => {
    const stub = serve(
      table({
        [`GET ${COMMITS}/refs/heads/main`]: SHA,
        [`POST ${API}/repos/acme/api/git/refs`]: { status: 201, body: "{}" },
      }),
    );
    await run(async () => {
      await expect(
        tools.call("github_branch_create", {
          ...REPO_ARGS,
          branch: "b",
          fromRef: "main",
          expectedSha: SHA2,
        }),
      ).rejects.toThrow(`fromRef resolves to ${SHA}, not the approved ${SHA2}`);
    });
    expect(log(stub)).toEqual([`GET ${COMMITS}/refs/heads/main`]);
    await run(() =>
      tools.call("github_branch_create", {
        ...REPO_ARGS,
        branch: "b",
        fromRef: "main",
        expectedSha: SHA,
      }),
    );
    expect(log(stub).filter((l) => l.startsWith("POST"))).toHaveLength(1);
  });

  it("refuses an expectedSha that is not 40 hex", async () => {
    const stub = serve("{}");
    await run(async () => {
      await expect(
        tools.call("github_branch_create", {
          ...REPO_ARGS,
          branch: "b",
          fromRef: "main",
          expectedSha: "abc",
        }),
      ).rejects.toThrow();
    });
    expect(stub.calls).toEqual([]);
  });

  const BAD_REFS = [
    "../x",
    "a/../b",
    "a..b",
    "/x",
    "x/",
    "a//b",
    "a\u0001b",
    "a b",
    "a\nb",
    "x?y=1",
    "a+b",
    "a/.hidden",
    "a/b.lock",
    "-x",
    "refs/../../etc",
    "a%2e%2e/b",
    "x".repeat(256),
    "",
  ];

  it("refuses an unsafe fromRef, branch or ref before any request", async () => {
    const stub = serve("{}");
    await run(async () => {
      for (const bad of BAD_REFS) {
        await expect(
          tools.call("github_branch_create", { ...REPO_ARGS, branch: "ok", fromRef: bad }),
        ).rejects.toThrow();
        await expect(
          tools.call("github_branch_create", { ...REPO_ARGS, branch: bad, fromRef: "main" }),
        ).rejects.toThrow();
        await expect(tools.call("github_ref_get", { ...REPO_ARGS, ref: bad })).rejects.toThrow();
      }
    });
    expect(stub.calls).toEqual([]);
  });

  it("sends nothing at all when GITHUB_PAT is missing", async () => {
    const stub = serve("{}");
    await expect(
      tools.call("github_branch_create", { ...REPO_ARGS, branch: "b", fromRef: "main" }),
    ).rejects.toThrow("GITHUB_PAT");
    expect(stub.calls).toEqual([]);
  });

  it("honours a GitHub Enterprise Server base without doubling /api/v3", async () => {
    process.env["GITHUB_API_BASE_URL"] = "https://ghe.example.com/api/v3";
    const stub = serve(
      table({
        "GET https://ghe.example.com/api/v3/repos/acme/api/commits/refs/heads/main": SHA,
        "POST https://ghe.example.com/api/v3/repos/acme/api/git/refs": { status: 201, body: "{}" },
      }),
    );
    await run(() =>
      tools.call("github_branch_create", { ...REPO_ARGS, branch: "b", fromRef: "main" }),
    );
    expect(stub.calls).toHaveLength(2);
  });

  it("ref_get reports a branch, a tag, and a sha", async () => {
    serve(
      table({
        [`GET ${COMMITS}/refs/heads/main`]: SHA,
        [`GET ${COMMITS}/refs/tags/v2`]: SHA2,
        [`GET ${COMMITS}/refs/heads/v2`]: { status: 404, body: "{}" },
      }),
    );
    await run(async () => {
      expect(await tools.callJson("github_ref_get", { ...REPO_ARGS, ref: "heads/main" })).toEqual({
        ref: "heads/main",
        kind: "branch",
        sha: SHA,
      });
      expect(await tools.callJson("github_ref_get", { ...REPO_ARGS, ref: "v2" })).toEqual({
        ref: "v2",
        kind: "tag",
        sha: SHA2,
      });
      expect(await tools.callJson("github_ref_get", { ...REPO_ARGS, ref: SHA })).toEqual({
        ref: SHA,
        kind: "sha",
        sha: SHA,
      });
    });
  });

  it("ref_get on an unknown ref throws naming the ref", async () => {
    serve({ status: 404, body: '{"message":"No commit found for the ref ghost"}' });
    await run(async () => {
      await expect(tools.call("github_ref_get", { ...REPO_ARGS, ref: "ghost" })).rejects.toThrow(
        "ghost",
      );
    });
  });
});

describe("github tag create and commit push (gateway mode)", () => {
  let tools: CapturedTools;
  beforeEach(() => {
    setConnectorMode("gateway");
    tools = captureTools(registerGithubTools);
  });

  it("creates a lightweight tag at the given sha", async () => {
    const stub = serve(`{"ref":"refs/tags/v1"}`);
    await withEnv({ GITHUB_PAT: "ghp_test" }, () =>
      tools.call("github_tag_create", { owner: "acme", repo: "api", tag: "v1", sha: SHA2 }),
    );
    expect(`${stub.only.method} ${stub.only.url}`).toBe(`POST ${API}/repos/acme/api/git/refs`);
    expect(JSON.parse(stub.only.body ?? "null")).toEqual({ ref: "refs/tags/v1", sha: SHA2 });
  });

  it("answers commit push as not implemented, without any request", async () => {
    const stub = serve("{}");
    const out = await tools.callJson("github_commit_push", { owner: "acme", repo: "api" });
    expect(out).toMatchObject({ code: "NOT_IMPLEMENTED" });
    expect(stub.calls).toEqual([]);
  });
});

describe("github branch delete refused upstream (gateway mode)", () => {
  it("quotes the status and body", async () => {
    setConnectorMode("gateway");
    const tools = captureTools(registerGithubTools);
    serve({ status: 422, body: "Reference does not exist" });
    await expect(
      withEnv({ GITHUB_PAT: "ghp_test" }, () =>
        tools.call("github_branch_delete", { owner: "acme", repo: "api", branch: "gone" }),
      ),
    ).rejects.toThrow("GitHub 422: Reference does not exist");
  });
});
