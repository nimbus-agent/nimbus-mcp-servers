import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  type CapturedTools,
  captureTools,
  type FetchStub,
  stubFetch,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { registerGitlabTools } from "../src/tools.ts";
import { API, BASE, freshRepo, gitlabReply, HEAD, type Repo, writes } from "./commit-fixtures.ts";

const PROJ = `${API}/projects/group%2Frepo`;

let repo: Repo;
let http: FetchStub | undefined;
let tools: CapturedTools;

function serve(): FetchStub {
  http?.restore();
  http = stubFetch(gitlabReply(() => repo));
  return http;
}

beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
  process.env["GITLAB_PAT"] = "glpat-test";
  delete process.env["GITLAB_API_BASE_URL"];
  repo = freshRepo();
  tools = captureTools(registerGitlabTools);
});

afterEach(() => {
  http?.restore();
  http = undefined;
  delete process.env["GITLAB_PAT"];
  resetConnectorModeForTests();
});

describe("gitlab_files_get", () => {
  it("resolves the ref and reads each path with the fully encoded file path", async () => {
    const stub = serve();
    const out = (await tools.callJson("gitlab_files_get", {
      projectPath: "group/repo",
      ref: "main",
      paths: ["lib/class.rb", "nope.txt", "logo.png", "big.txt", "bin/run.sh"],
    })) as { headSha: string; files: Record<string, unknown>[] };
    expect(out.headSha).toBe(HEAD);
    const by = Object.fromEntries(out.files.map((f) => [f["path"], f]));
    expect(by["lib/class.rb"]).toMatchObject({
      exists: true,
      content: "class A; end",
      lastCommitId: "c5",
    });
    expect(by["nope.txt"]).toEqual({ path: "nope.txt", exists: false });
    expect(by["logo.png"]).toMatchObject({ withheld: "binary" });
    expect(by["big.txt"]).toMatchObject({ withheld: "too-large" });
    expect(by["bin/run.sh"]).toMatchObject({ executable: true });
    // Slashes as %2F AND dots as %2E, as the page's example (lib%2Fclass%2Erb) does.
    expect(stub.calls[1]?.url).toBe(`${PROJ}/repository/files/lib%2Fclass%2Erb?ref=${HEAD}`);
    expect(stub.calls.every((c) => c.headers["private-token"] === "glpat-test")).toBe(true);
  });

  it("refuses bad paths and a missing token before any request", async () => {
    const stub = serve();
    for (const paths of [["../x"], ["a//b"], [".git/x"], []]) {
      await expect(
        tools.call("gitlab_files_get", { projectPath: "group/repo", ref: "main", paths }),
      ).rejects.toThrow();
    }
    delete process.env["GITLAB_PAT"];
    await expect(
      tools.call("gitlab_files_get", { projectPath: "group/repo", ref: "main", paths: ["a"] }),
    ).rejects.toThrow("GITLAB_PAT is not set");
    expect(stub.calls).toEqual([]);
  });
});

describe("gitlab_files_get: the combined content cap", () => {
  async function read(paths: string[]): Promise<Record<string, Record<string, unknown>>> {
    const out = (await tools.callJson("gitlab_files_get", {
      projectPath: "group/repo",
      ref: "main",
      paths,
    })) as { files: Record<string, unknown>[] };
    return Object.fromEntries(out.files.map((f) => [String(f["path"]), f]));
  }

  it("files that add up to exactly 192 KiB are all returned", async () => {
    serve();
    const by = await read(["p1.txt", "p2.txt"]);
    expect(by["p1.txt"]).toHaveProperty("content");
    expect(by["p2.txt"]).toHaveProperty("content");
  });

  it("one byte more withholds that file and every later one, keeping their metadata", async () => {
    serve();
    const by = await read(["p1.txt", "p4.txt", "p3.txt"]);
    expect(by["p1.txt"]).toHaveProperty("content");
    expect(by["p4.txt"]).toMatchObject({ lastCommitId: "d4", withheld: "budget" });
    expect(by["p4.txt"]).not.toHaveProperty("content");
    expect(by["p3.txt"]).toMatchObject({ lastCommitId: "d3", withheld: "budget" });
    expect(by["p3.txt"]).not.toHaveProperty("content");
  });

  it("the read is not refused: absent files and the files before the cap are still reported", async () => {
    serve();
    const by = await read(["README.md", "p1.txt", "p2.txt", "nope.txt"]);
    expect(by["README.md"]).toHaveProperty("content");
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

  for (const tool of ["gitlab_commit_prepare", "gitlab_commit_create"]) {
    it(`${tool} refuses a path that is also a directory of another, and a path named twice`, async () => {
      const stub = serve();
      for (const files of COLLIDING) {
        await expect(
          tools.call(tool, { ...BASE, message: "m", expectedHeadSha: HEAD, files }),
        ).rejects.toThrow(/path collision|duplicate file path/);
      }
      expect(stub.calls).toEqual([]);
    });
  }
});

describe("gitlab_commit_prepare", () => {
  it("returns the head and each file's state with no write request", async () => {
    const stub = serve();
    const out = await tools.callJson("gitlab_commit_prepare", {
      ...BASE,
      files: [
        { path: "README.md", content: "new" },
        { path: "bin/run.sh", content: "x" },
        { path: "fresh.txt", content: "x" },
      ],
    });
    expect(out).toEqual({
      headSha: HEAD,
      files: [
        {
          path: "README.md",
          exists: true,
          lastCommitId: "c1",
          executable: false,
          oldContent: "hello",
        },
        {
          path: "bin/run.sh",
          exists: true,
          lastCommitId: "c2",
          executable: true,
          oldContent: "#!sh",
        },
        { path: "fresh.txt", exists: false },
      ],
    });
    expect(writes(stub)).toEqual([]);
  });

  it("refuses non-text targets, >20 files, duplicates, and an over-cap commit", async () => {
    const stub = serve();
    for (const path of ["logo.png", "big.txt"]) {
      await expect(
        tools.call("gitlab_commit_prepare", { ...BASE, files: [{ path, content: "x" }] }),
      ).rejects.toThrow("not a text file the commit tools can overwrite");
    }
    const many = Array.from({ length: 21 }, (_, i) => ({ path: `f${String(i)}`, content: "x" }));
    await expect(tools.call("gitlab_commit_prepare", { ...BASE, files: many })).rejects.toThrow();
    await expect(
      tools.call("gitlab_commit_prepare", {
        ...BASE,
        files: [
          { path: "a", content: "1" },
          { path: "a", content: "2" },
        ],
      }),
    ).rejects.toThrow("duplicate file path");
    await expect(
      tools.call("gitlab_commit_prepare", {
        ...BASE,
        files: [{ path: "README.md", content: "x".repeat(192 * 1024 - 2) }],
      }),
    ).rejects.toThrow("commit too large");
    expect(writes(stub)).toEqual([]);
  });

  it("a missing branch and bad input are refused", async () => {
    const stub = serve();
    await expect(
      tools.call("gitlab_commit_prepare", {
        ...BASE,
        branch: "gone",
        files: [{ path: "a", content: "x" }],
      }),
    ).rejects.toThrow('branch "gone" not found');
    const before = stub.calls.length;
    await expect(
      tools.call("gitlab_commit_prepare", {
        ...BASE,
        branch: "../x",
        files: [{ path: "a", content: "x" }],
      }),
    ).rejects.toThrow();
    expect(stub.calls).toHaveLength(before);
  });
});
