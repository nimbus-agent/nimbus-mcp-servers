// Committing files, and the commit tools in standalone mode.

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  approvedStandaloneWrite,
  type CapturedTools,
  captureStandaloneTools,
  captureTools,
  type FetchStub,
  stubFetch,
  withEnv,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { registerGithubTools } from "../src/tools.ts";
import {
  BASE,
  freshRepo,
  githubReply,
  HEAD,
  line,
  posts,
  REPO,
  type Repo,
  ROOT_TREE,
  SRC_TREE,
} from "./commit-fixtures.ts";

const OTHER_HEAD = "b".repeat(40);

let repo: Repo;
let http: FetchStub | undefined;
let tools: CapturedTools;

function server(): FetchStub {
  http?.restore();
  http = stubFetch(githubReply(() => repo));
  return http;
}

beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
  repo = freshRepo();
  tools = captureTools(registerGithubTools);
});

afterEach(() => {
  http?.restore();
  http = undefined;
  resetConnectorModeForTests();
});

function call(name: string, args: Record<string, unknown>): Promise<unknown> {
  return withEnv({ GITHUB_PAT: "ghp_test" }, () => tools.callJson(name, args));
}

describe("github_file_commit", () => {
  const FILES = [
    { path: "run.sh", content: "#!/bin/sh\necho hi\n" },
    { path: "src/new.ts", content: "export const n = 1;\n" },
  ];
  const INPUT = { ...BASE, message: "Update files", files: FILES, expectedHeadSha: HEAD };

  it("runs the documented sequence: head, tree, blobs, tree, commit, fast-forward ref update", async () => {
    const stub = server();
    const out = await call("github_file_commit", INPUT);
    expect(out).toEqual({ ok: true, commitSha: "nc", branch: "main", parent: HEAD });
    expect(stub.calls.map(line)).toEqual([
      "GET /commits/refs/heads/main",
      `GET /git/commits/${HEAD}`,
      `GET /git/trees/${ROOT_TREE}`,
      "GET /git/blobs/r2",
      `GET /git/trees/${SRC_TREE}`,
      "POST /git/blobs",
      "POST /git/blobs",
      "POST /git/trees",
      "POST /git/commits",
      "PATCH /git/refs/heads/main",
    ]);
    const body = (i: number): unknown => JSON.parse(stub.calls[i]?.body ?? "null");
    expect(body(5)).toEqual({ content: FILES[0]?.content, encoding: "utf-8" });
    expect(body(6)).toEqual({ content: FILES[1]?.content, encoding: "utf-8" });
    // The existing file keeps its executable mode; the new one is a plain file.
    expect(body(7)).toEqual({
      base_tree: ROOT_TREE,
      tree: [
        { path: "run.sh", mode: "100755", type: "blob", sha: "nb1" },
        { path: "src/new.ts", mode: "100644", type: "blob", sha: "nb2" },
      ],
    });
    expect(body(8)).toEqual({ message: "Update files", tree: "nt", parents: [HEAD] });
    expect(body(9)).toEqual({ sha: "nc", force: false });
    for (const c of posts(stub)) expect(c.headers["authorization"]).toBe("Bearer ghp_test");
  });

  it("a branch name with a slash is encoded per segment in the ref path", async () => {
    const stub = server();
    await call("github_file_commit", { ...INPUT, branch: "feature/x" });
    expect(stub.calls.at(-1)?.url).toBe(`${REPO}/git/refs/heads/feature/x`);
  });

  it("a head that is not the approved one throws and makes ZERO write requests", async () => {
    const stub = server();
    repo.head = OTHER_HEAD;
    await expect(call("github_file_commit", INPUT)).rejects.toThrow(
      `branch head is ${OTHER_HEAD}, not the approved ${HEAD}`,
    );
    expect(posts(stub)).toEqual([]);
    expect(stub.calls).toHaveLength(1);
  });

  it("re-resolves the head at call time: a read taken once cannot satisfy it", async () => {
    const stub = server();
    await call("github_file_commit", INPUT);
    expect(stub.calls.filter((c) => c.url.includes("/commits/refs/heads/"))).toHaveLength(1);
    expect(stub.calls[0]?.url).toBe(`${REPO}/commits/refs/heads/main`);
  });

  it("refuses symlink, submodule and binary targets, and oversize, before any write", async () => {
    const stub = server();
    for (const path of ["link", "vendor", "logo.png", "big.txt"]) {
      await expect(
        call("github_file_commit", { ...INPUT, files: [{ path, content: "x" }] }),
      ).rejects.toThrow("not a text file the commit tools can overwrite");
    }
    await expect(
      call("github_file_commit", {
        ...INPUT,
        files: [{ path: "README.md", content: "x".repeat(192 * 1024) }],
      }),
    ).rejects.toThrow("commit too large");
    expect(posts(stub)).toEqual([]);
  });

  it("surfaces a 422 (or 409) on the ref update as a moved head or a refusal", async () => {
    server();
    repo.patch = { status: 422, body: '{"message":"Update is not a fast forward"}' };
    await expect(call("github_file_commit", INPUT)).rejects.toThrow(
      "GitHub 422: head moved or ref update refused: ",
    );
    repo.patch = { status: 409, body: "{}" };
    await expect(call("github_file_commit", INPUT)).rejects.toThrow("GitHub 409: head moved");
    repo.patch = { status: 500, body: "boom" };
    await expect(call("github_file_commit", INPUT)).rejects.toThrow("GitHub 500: boom");
  });

  it("a failed blob stops the commit before any tree exists", async () => {
    const stub = server();
    repo.blobStatus = 500;
    await expect(call("github_file_commit", INPUT)).rejects.toThrow("GitHub 500");
    expect(stub.calls.map(line).filter((l) => l.startsWith("POST"))).toEqual(["POST /git/blobs"]);
  });

  it("refuses bad paths, branch, sha and message, and a missing token, before any request", async () => {
    const stub = server();
    for (const bad of [
      { ...INPUT, expectedHeadSha: "abc" },
      { ...INPUT, branch: "../x" },
      { ...INPUT, message: "" },
      { ...INPUT, files: [{ path: "a/../b", content: "x" }] },
      { ...INPUT, files: [] },
    ]) {
      await expect(call("github_file_commit", bad)).rejects.toThrow();
    }
    await withEnv({ GITHUB_PAT: undefined }, async () => {
      await expect(tools.call("github_file_commit", INPUT)).rejects.toThrow(
        "GITHUB_PAT is not set",
      );
    });
    expect(stub.calls).toEqual([]);
  });

  it("a 302 on the ref update is refused, not replayed", async () => {
    const stub = server();
    repo.patch = { status: 302, headers: { Location: "https://evil.example/x" } };
    await expect(call("github_file_commit", INPUT)).rejects.toThrow(
      "answered a PATCH with a redirect",
    );
    expect(stub.calls.some((c) => c.url.includes("evil.example"))).toBe(false);
  });
});

describe("github_file_commit in standalone mode", () => {
  beforeEach(() => {
    resetConnectorModeForTests();
    setConnectorMode("standalone");
  });

  it("capturePreState reads the head and old blob shas BEFORE the first write, and is audited", async () => {
    const stub = server();
    const run = await withEnv({ GITHUB_PAT: "ghp_test" }, () =>
      approvedStandaloneWrite(
        registerGithubTools,
        { NIMBUS_MCP_GITHUB_WRITE_SCOPE: "repo:acme/api" },
        "github_file_commit",
        {
          ...BASE,
          message: "m",
          files: [{ path: "README.md", content: "new" }],
          expectedHeadSha: HEAD,
        },
      ),
    );
    expect(run.answer).toMatchObject({ ok: true, parent: HEAD });
    const lines = stub.calls.map(line);
    const firstWrite = lines.findIndex((l) => l.startsWith("POST") || l.startsWith("PATCH"));
    const captureReads = lines.slice(0, firstWrite).filter((l) => l.startsWith("GET /git/trees/"));
    // One tree read for the capture and one for the commit itself, both before any write.
    expect(captureReads.length).toBeGreaterThanOrEqual(2);
    expect(run.audit.find((e) => e.outcome === "executed")?.detail["preState"]).toEqual({
      branch: "main",
      headSha: HEAD,
      files: [{ path: "README.md", oldSha: "r1" }],
    });
    expect(run.chain.ok).toBe(true);
  });

  it("a head that moved after the capture is refused with no write", async () => {
    const stub = server();
    repo.head = OTHER_HEAD;
    await withEnv({ GITHUB_PAT: "ghp_test" }, async () => {
      await expect(
        approvedStandaloneWrite(
          registerGithubTools,
          { NIMBUS_MCP_GITHUB_WRITE_SCOPE: "repo:acme/api" },
          "github_file_commit",
          {
            ...BASE,
            message: "m",
            files: [{ path: "a.txt", content: "x" }],
            expectedHeadSha: HEAD,
          },
        ),
      ).rejects.toThrow("not the approved");
    });
    expect(posts(stub)).toEqual([]);
  });
});

describe("github_commit_prepare in standalone mode", () => {
  beforeEach(() => {
    resetConnectorModeForTests();
    setConnectorMode("standalone");
  });

  it("is offered to a client that cannot prompt, and refuses out of scope before any request", async () => {
    const stub = server();
    await withEnv(
      { GITHUB_PAT: "ghp_test", NIMBUS_MCP_GITHUB_WRITE_SCOPE: "repo:other/thing" },
      async () => {
        const { tools: standalone } = captureStandaloneTools(registerGithubTools, {
          elicitation: false,
        });
        expect(standalone.names()).toContain("github_commit_prepare");
        expect(standalone.names()).not.toContain("github_file_commit");
        const res = (await standalone.callJson("github_commit_prepare", {
          ...BASE,
          files: [{ path: "a.txt", content: "x" }],
        })) as { ok: boolean; error: string };
        expect(res.ok).toBe(false);
        expect(res.error).toContain("out of scope: repo:acme/api");
      },
    );
    expect(stub.calls).toEqual([]);
  });

  it("in scope it runs and returns the prepared state", async () => {
    server();
    await withEnv(
      { GITHUB_PAT: "ghp_test", NIMBUS_MCP_GITHUB_WRITE_SCOPE: "repo:acme/api" },
      async () => {
        const { tools: standalone } = captureStandaloneTools(registerGithubTools, {
          elicitation: false,
        });
        const res = (await standalone.callJson("github_commit_prepare", {
          ...BASE,
          files: [{ path: "a.txt", content: "x" }],
        })) as { headSha: string };
        expect(res.headSha).toBe(HEAD);
      },
    );
  });
});
