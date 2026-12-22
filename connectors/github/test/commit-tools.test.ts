import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  type CapturedTools,
  captureTools,
  type FetchStub,
  stubFetch,
  withEnv,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { registerGithubTools } from "../src/tools.ts";
import { BASE, freshRepo, githubReply, HEAD, line, posts, type Repo } from "./commit-fixtures.ts";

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

describe("github_files_get", () => {
  it("resolves the ref, then returns text content, absent files and withheld kinds", async () => {
    server();
    const out = (await call("github_files_get", {
      owner: "acme",
      repo: "api",
      ref: "main",
      paths: ["README.md", "src/a.ts", "nope.txt", "link", "vendor", "logo.png", "big.txt"],
    })) as { ref: string; headSha: string; files: Record<string, unknown>[] };
    expect(out.headSha).toBe(HEAD);
    const byPath = Object.fromEntries(out.files.map((f) => [f["path"], f]));
    expect(byPath["README.md"]).toMatchObject({
      exists: true,
      mode: "100644",
      sha: "r1",
      content: "hello",
    });
    expect(byPath["src/a.ts"]).toMatchObject({ exists: true, content: "export {}" });
    expect(byPath["nope.txt"]).toEqual({ path: "nope.txt", exists: false });
    expect(byPath["link"]).toMatchObject({ withheld: "not-regular" });
    expect(byPath["vendor"]).toMatchObject({ withheld: "not-regular" });
    expect(byPath["logo.png"]).toMatchObject({ withheld: "binary" });
    expect(byPath["big.txt"]).toMatchObject({ withheld: "too-large" });
    expect(byPath["logo.png"]).not.toHaveProperty("content");
  });

  it("refuses bad paths and a missing token before any request", async () => {
    const stub = server();
    for (const paths of [["../x"], ["a//b"], ["/abs"], ["a/.git/config"], ["a\\b"], []]) {
      await expect(
        call("github_files_get", { owner: "acme", repo: "api", ref: "main", paths }),
      ).rejects.toThrow();
    }
    await withEnv({ GITHUB_PAT: undefined }, async () => {
      await expect(
        tools.call("github_files_get", { owner: "acme", repo: "api", ref: "main", paths: ["a"] }),
      ).rejects.toThrow("GITHUB_PAT is not set");
    });
    expect(stub.calls).toEqual([]);
  });
});

describe("github_files_get: the combined content cap", () => {
  async function read(paths: string[]): Promise<Record<string, Record<string, unknown>>> {
    const out = (await call("github_files_get", {
      owner: "acme",
      repo: "api",
      ref: "main",
      paths,
    })) as { files: Record<string, unknown>[] };
    return Object.fromEntries(out.files.map((f) => [String(f["path"]), f]));
  }

  it("files that add up to exactly 192 KiB are all returned", async () => {
    const stub = server();
    const by = await read(["p1.txt", "p2.txt"]);
    expect(by["p1.txt"]).toHaveProperty("content");
    expect(by["p2.txt"]).toHaveProperty("content");
    expect(stub.calls.filter((c) => c.url.includes("/git/blobs/"))).toHaveLength(2);
  });

  it("one byte more withholds that file and every later one, without fetching their blobs", async () => {
    const stub = server();
    const by = await read(["p1.txt", "p4.txt", "p3.txt"]);
    expect(by["p1.txt"]).toHaveProperty("content");
    expect(by["p4.txt"]).toMatchObject({ exists: true, sha: "p4", withheld: "budget" });
    expect(by["p4.txt"]).not.toHaveProperty("content");
    // p3 is one byte and would fit, but the budget is spent once a file did not fit.
    expect(by["p3.txt"]).toMatchObject({ withheld: "budget" });
    expect(by["p3.txt"]).not.toHaveProperty("content");
    expect(stub.calls.filter((c) => c.url.includes("/git/blobs/")).map(line)).toEqual([
      "GET /git/blobs/p1",
    ]);
  });

  it("the read is not refused: absent files and the files before the cap are still reported", async () => {
    server();
    const by = await read(["README.md", "p1.txt", "p2.txt", "p3.txt", "nope.txt"]);
    expect(by["README.md"]).toHaveProperty("content");
    expect(by["p1.txt"]).toHaveProperty("content");
    expect(by["p2.txt"]).toMatchObject({ withheld: "budget" });
    expect(by["nope.txt"]).toEqual({ path: "nope.txt", exists: false });
  });
});

describe("colliding paths in one request are refused before any request", () => {
  const COLLIDING = [
    [
      { path: "src", content: "1" },
      { path: "src/a.ts", content: "2" },
    ],
    [
      { path: "src/a.ts", content: "2" },
      { path: "src", content: "1" },
    ],
    [
      { path: "x.txt", content: "1" },
      { path: "x.txt", content: "2" },
    ],
  ];

  for (const tool of ["github_commit_prepare", "github_file_commit"]) {
    it(`${tool} refuses a path that is also a directory of another, and a path named twice`, async () => {
      const stub = server();
      for (const files of COLLIDING) {
        await expect(
          call(tool, { ...BASE, message: "m", expectedHeadSha: HEAD, files }),
        ).rejects.toThrow(/path collision|duplicate file path/);
      }
      expect(stub.calls).toEqual([]);
    });
  }
});

describe("github_commit_prepare", () => {
  const FILES = [
    { path: "README.md", content: "hello world" },
    { path: "src/new.ts", content: "x" },
  ];

  it("returns the head and each file's current state, with no write request", async () => {
    const stub = server();
    const out = await call("github_commit_prepare", { ...BASE, files: FILES });
    expect(out).toEqual({
      headSha: HEAD,
      files: [
        { path: "README.md", exists: true, mode: "100644", oldSha: "r1", oldContent: "hello" },
        { path: "src/new.ts", exists: false, mode: "100644" },
      ],
    });
    expect(posts(stub)).toEqual([]);
  });

  it("refuses an existing file it cannot overwrite as text", async () => {
    server();
    for (const path of ["link", "vendor", "logo.png", "big.txt"]) {
      await expect(
        call("github_commit_prepare", { ...BASE, files: [{ path, content: "x" }] }),
      ).rejects.toThrow("not a text file the commit tools can overwrite");
    }
  });

  it("refuses more than 20 files, duplicate paths, and old plus new over 192 KiB (no truncation)", async () => {
    const stub = server();
    const many = Array.from({ length: 21 }, (_, i) => ({
      path: `f${String(i)}.txt`,
      content: "x",
    }));
    await expect(call("github_commit_prepare", { ...BASE, files: many })).rejects.toThrow();
    await expect(
      call("github_commit_prepare", {
        ...BASE,
        files: [
          { path: "a.txt", content: "1" },
          { path: "a.txt", content: "2" },
        ],
      }),
    ).rejects.toThrow("duplicate file path");
    expect(stub.calls).toEqual([]);
    // 190 KiB of new content plus the 5 old bytes is under; 192 KiB of new plus 5 old is over.
    const under = "x".repeat(190 * 1024);
    await call("github_commit_prepare", {
      ...BASE,
      files: [{ path: "README.md", content: under }],
    });
    await expect(
      call("github_commit_prepare", {
        ...BASE,
        files: [{ path: "README.md", content: "x".repeat(192 * 1024 - 2) }],
      }),
    ).rejects.toThrow("commit too large");
  });

  it("refuses a truncated directory listing rather than guessing a file is new", async () => {
    server();
    repo.truncatedRoot = true;
    await expect(call("github_commit_prepare", { ...BASE, files: FILES })).rejects.toThrow(
      "truncated a directory listing",
    );
  });

  it("refuses a path under a file, a missing branch, bad input and a missing token", async () => {
    const stub = server();
    await expect(
      call("github_commit_prepare", { ...BASE, files: [{ path: "README.md/x", content: "x" }] }),
    ).rejects.toThrow("is a file, not a directory");
    await expect(
      call("github_commit_prepare", { ...BASE, branch: "gone", files: FILES }),
    ).rejects.toThrow("not found");
    const before = stub.calls.length;
    for (const bad of [
      { ...BASE, branch: "../x", files: FILES },
      { ...BASE, owner: "..", files: FILES },
      { ...BASE, files: [{ path: "../x", content: "x" }] },
      { ...BASE, files: [] },
    ]) {
      await expect(call("github_commit_prepare", bad)).rejects.toThrow();
    }
    await withEnv({ GITHUB_PAT: undefined }, async () => {
      await expect(tools.call("github_commit_prepare", { ...BASE, files: FILES })).rejects.toThrow(
        "GITHUB_PAT is not set",
      );
    });
    expect(stub.calls).toHaveLength(before);
  });
});
