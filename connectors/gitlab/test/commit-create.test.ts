// Committing files, what may stand in the way, and standalone mode.

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  approvedStandaloneWrite,
  type CapturedTools,
  captureStandaloneTools,
  captureTools,
  type FetchStub,
  type RecordedRequest,
  stubFetch,
  withEnv,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { registerGitlabTools } from "../src/tools.ts";
import { API, BASE, freshRepo, gitlabReply, HEAD, type Repo, writes } from "./commit-fixtures.ts";

const OTHER = "b".repeat(40);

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

const line = (r: RecordedRequest): string => `${r.method} ${r.url.slice(API.length)}`;

describe("gitlab_commit_create", () => {
  const INPUT = {
    ...BASE,
    message: "Update",
    expectedHeadSha: HEAD,
    files: [
      { path: "README.md", content: "new readme" },
      { path: "lib/class.rb", content: "class B; end" },
      { path: "docs/new.md", content: "fresh" },
    ],
  };

  it("checks the head, reads each existing file at it, then POSTs one commit with exact actions", async () => {
    const stub = serve();
    const out = await tools.callJson("gitlab_commit_create", INPUT);
    expect(out).toEqual({
      ok: true,
      commitId: "newcommit",
      branch: "main",
      parent: HEAD,
      webUrl: "https://gitlab.com/c",
      movedHead: false,
    });
    expect(stub.calls.map(line)).toEqual([
      "GET /projects/group%2Frepo/repository/branches/main",
      `GET /projects/group%2Frepo/repository/files/README%2Emd?ref=${HEAD}`,
      `GET /projects/group%2Frepo/repository/files/lib%2Fclass%2Erb?ref=${HEAD}`,
      `GET /projects/group%2Frepo/repository/files/docs%2Fnew%2Emd?ref=${HEAD}`,
      // One listing per distinct parent directory, in sorted order, after the reads and before the POST.
      `GET /projects/group%2Frepo/repository/tree?ref=${HEAD}&per_page=100&page=1`,
      `GET /projects/group%2Frepo/repository/tree?path=docs&ref=${HEAD}&per_page=100&page=1`,
      `GET /projects/group%2Frepo/repository/tree?path=lib&ref=${HEAD}&per_page=100&page=1`,
      "POST /projects/group%2Frepo/repository/commits",
    ]);
    const post = stub.calls.at(-1);
    expect(post?.headers["content-type"]).toBe("application/json");
    // last_commit_id on UPDATE actions only; none on the create; no force, no start_branch.
    expect(JSON.parse(post?.body ?? "null")).toEqual({
      branch: "main",
      commit_message: "Update",
      actions: [
        {
          action: "update",
          file_path: "README.md",
          content: "new readme",
          encoding: "text",
          last_commit_id: "c1",
        },
        {
          action: "update",
          file_path: "lib/class.rb",
          content: "class B; end",
          encoding: "text",
          last_commit_id: "c5",
        },
        { action: "create", file_path: "docs/new.md", content: "fresh", encoding: "text" },
      ],
    });
    expect(post?.body).not.toContain("force");
    expect(post?.body).not.toContain("start_branch");
  });

  it("a head that is not the approved one throws and makes NO POST", async () => {
    const stub = serve();
    repo.head = OTHER;
    await expect(tools.callJson("gitlab_commit_create", INPUT)).rejects.toThrow(
      `branch head is ${OTHER}, not the approved ${HEAD}`,
    );
    expect(writes(stub)).toEqual([]);
    expect(stub.calls).toHaveLength(1);
  });

  it("reports movedHead when the new commit's parent is not the approved head", async () => {
    serve();
    repo.commit = {
      status: 201,
      body: JSON.stringify({ id: "n", parent_ids: [OTHER], web_url: "u" }),
    };
    expect(
      ((await tools.callJson("gitlab_commit_create", INPUT)) as { movedHead: boolean }).movedHead,
    ).toBe(true);
    repo.commit = { status: 201, body: JSON.stringify({ id: "n" }) };
    expect(
      ((await tools.callJson("gitlab_commit_create", INPUT)) as { movedHead: boolean }).movedHead,
    ).toBe(true);
  });

  it("surfaces GitLab's 400 (for example a last_commit_id mismatch) verbatim", async () => {
    serve();
    repo.commit = { status: 400, body: '{"message":"file changed"}' };
    await expect(tools.callJson("gitlab_commit_create", INPUT)).rejects.toThrow(
      'GitLab 400: {"message":"file changed"}',
    );
  });

  it("refuses binary and oversize targets before the POST", async () => {
    const stub = serve();
    for (const path of ["logo.png", "big.txt"]) {
      await expect(
        tools.call("gitlab_commit_create", { ...INPUT, files: [{ path, content: "x" }] }),
      ).rejects.toThrow("not a text file the commit tools can overwrite");
    }
    expect(writes(stub)).toEqual([]);
  });

  it("refuses bad input and a missing token before any request; a 307 on the POST is refused", async () => {
    const stub = serve();
    for (const bad of [
      { ...INPUT, expectedHeadSha: "abc" },
      { ...INPUT, branch: "../x" },
      { ...INPUT, message: "" },
      { ...INPUT, files: [{ path: "a/../b", content: "x" }] },
    ]) {
      await expect(tools.call("gitlab_commit_create", bad)).rejects.toThrow();
    }
    delete process.env["GITLAB_PAT"];
    await expect(tools.call("gitlab_commit_create", INPUT)).rejects.toThrow(
      "GITLAB_PAT is not set",
    );
    expect(stub.calls).toEqual([]);

    process.env["GITLAB_PAT"] = "glpat-test";
    repo.commit = { status: 307, headers: { Location: "https://evil.example/x" } };
    await expect(tools.callJson("gitlab_commit_create", INPUT)).rejects.toThrow(
      "answered a POST with a redirect (307)",
    );
    expect(stub.calls.some((c) => c.url.includes("evil.example"))).toBe(false);
  });

  it("a cross-origin 302 on a read is refused and no request reaches the other origin", async () => {
    const stub = serve();
    http?.restore();
    http = stubFetch({ status: 302, headers: { Location: "https://evil.example/x" } });
    await expect(
      tools.call("gitlab_files_get", { projectPath: "group/repo", ref: "main", paths: ["a"] }),
    ).rejects.toThrow("redirected to another origin");
    void stub;
    expect(http.calls).toHaveLength(1);
  });
});

describe("gitlab symlinks, submodules and directories in the way (the files API reports no mode)", () => {
  const ONE = (path: string) => [{ path, content: "x" }];

  /** The refusal must come before any write, whichever tool is asked. */
  async function refused(
    path: string,
    why: RegExp = /not a text file the commit tools can overwrite/,
  ) {
    const stub = serve();
    await expect(
      tools.call("gitlab_commit_prepare", { ...BASE, files: ONE(path) }),
    ).rejects.toThrow(why);
    await expect(
      tools.call("gitlab_commit_create", {
        ...BASE,
        message: "m",
        expectedHeadSha: HEAD,
        files: ONE(path),
      }),
    ).rejects.toThrow(why);
    expect(writes(stub)).toEqual([]);
    return stub;
  }

  it("refuses a symlink (mode 120000), which the files API serves as plain text", async () => {
    repo = freshRepo();
    repo.modes["link.txt"] = "120000";
    const stub = await refused("link.txt");
    // The tree was read for its directory, with the exact request.
    expect(stub.calls.map(line)).toContain(
      `GET /projects/group%2Frepo/repository/tree?ref=${HEAD}&per_page=100&page=1`,
    );
  });

  it("refuses a submodule (mode 160000, type commit) where a file is to be created", async () => {
    repo = freshRepo();
    repo.extra.push({ path: "vendor/sub", type: "commit", mode: "160000" });
    await refused("vendor/sub");
  });

  it("refuses a directory where a file is expected", async () => {
    repo = freshRepo();
    repo.extra.push({ path: "docs", type: "tree", mode: "040000" });
    await refused("docs");
  });

  it("refuses an existing file the listing does not show (it cannot be verified)", async () => {
    repo = freshRepo();
    repo.hidden.push("README.md");
    await refused("README.md");
  });

  it("accepts a plain blob (100644 and 100755) and an absent path, and reads each directory once", async () => {
    const stub = serve();
    await tools.callJson("gitlab_commit_prepare", {
      ...BASE,
      files: [
        { path: "README.md", content: "1" },
        { path: "bin/run.sh", content: "2" },
        { path: "bin/new.sh", content: "3" },
      ],
    });
    const trees = stub.calls.map(line).filter((l) => l.includes("/repository/tree"));
    expect(trees).toEqual([
      `GET /projects/group%2Frepo/repository/tree?ref=${HEAD}&per_page=100&page=1`,
      `GET /projects/group%2Frepo/repository/tree?path=bin&ref=${HEAD}&per_page=100&page=1`,
    ]);
  });

  it("pages a long directory until a short page, and finds a file on the second page", async () => {
    repo = freshRepo();
    for (let i = 0; i < 150; i++) {
      repo.extra.push({ path: `many/f${String(i)}.txt`, type: "blob", mode: "100644" });
    }
    repo.extra.push({ path: "many/link", type: "blob", mode: "120000" });
    const stub = await refused("many/link");
    const pages = stub.calls.map(line).filter((l) => l.includes("path=many"));
    // 151 entries: a full page of 100, then a short one; each tool read both pages.
    expect(pages.slice(0, 2)).toEqual([
      `GET /projects/group%2Frepo/repository/tree?path=many&ref=${HEAD}&per_page=100&page=1`,
      `GET /projects/group%2Frepo/repository/tree?path=many&ref=${HEAD}&per_page=100&page=2`,
    ]);
  });

  it("a directory that does not exist (404) lists as empty, so a new file under it is allowed", async () => {
    serve();
    const out = (await tools.callJson("gitlab_commit_prepare", {
      ...BASE,
      files: [{ path: "brand/new/file.txt", content: "x" }],
    })) as { files: { exists: boolean }[] };
    expect(out.files[0]?.exists).toBe(false);
  });
});

describe("gitlab commit tools in standalone mode", () => {
  beforeEach(() => {
    resetConnectorModeForTests();
    setConnectorMode("standalone");
  });

  it("capturePreState reads the head and last_commit_ids BEFORE the POST, and is audited", async () => {
    const stub = serve();
    const run = await approvedStandaloneWrite(
      registerGitlabTools,
      { NIMBUS_MCP_GITLAB_WRITE_SCOPE: "repo:group/repo" },
      "gitlab_commit_create",
      {
        ...BASE,
        message: "m",
        files: [{ path: "README.md", content: "new" }],
        expectedHeadSha: HEAD,
      },
    );
    expect(run.answer).toMatchObject({ ok: true, parent: HEAD });
    const lines = stub.calls.map(line);
    const firstPost = lines.findIndex((l) => l.startsWith("POST"));
    expect(
      lines.slice(0, firstPost).filter((l) => l.includes("/repository/files/")).length,
    ).toBeGreaterThanOrEqual(2);
    expect(run.audit.find((e) => e.outcome === "executed")?.detail["preState"]).toEqual({
      branch: "main",
      headSha: HEAD,
      files: [{ path: "README.md", lastCommitId: "c1" }],
    });
    expect(run.chain.ok).toBe(true);
  });

  it("the prepare tool is offered to a client that cannot prompt and is scope-checked", async () => {
    const stub = serve();
    await withEnv({ NIMBUS_MCP_GITLAB_WRITE_SCOPE: "repo:other/thing" }, async () => {
      const { tools: t } = captureStandaloneTools(registerGitlabTools, { elicitation: false });
      expect(t.names()).toContain("gitlab_commit_prepare");
      expect(t.names()).not.toContain("gitlab_commit_create");
      const res = (await t.callJson("gitlab_commit_prepare", {
        ...BASE,
        files: [{ path: "a", content: "x" }],
      })) as { ok: boolean; error: string };
      expect(res.ok).toBe(false);
      expect(res.error).toContain("out of scope: repo:group/repo");
    });
    expect(stub.calls).toEqual([]);
  });
});
