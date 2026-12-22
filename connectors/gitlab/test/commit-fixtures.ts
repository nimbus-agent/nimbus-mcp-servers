// A fake repository shared by the GitLab commit tool tests.

import type {
  FetchStub,
  RecordedRequest,
  StubReply,
} from "../../../scripts/connector-tool-harness.ts";

export const API = "https://gitlab.com/api/v4";
export const HEAD = "a".repeat(40);
const b64 = (text: string): string => Buffer.from(text, "utf8").toString("base64");

export type Repo = {
  head: string;
  /** path -> GitLab file reply (404 when absent). */
  files: Record<string, { content: string; lastCommitId: string; exec?: boolean; size?: number }>;
  commit: StubReply;
  /** path -> the tree listing's mode, where it is not the plain one. */
  modes: Record<string, string>;
  /** Tree entries that are not in `files`: a submodule, a directory, a long listing. */
  extra: { path: string; type: string; mode: string }[];
  /** Paths the files API serves but the tree listing leaves out. */
  hidden: string[];
};
export const writes = (s: FetchStub): RecordedRequest[] =>
  s.calls.filter((c) => c.method !== "GET");
export const BASE = { projectPath: "group/repo", branch: "main" };

export function freshRepo(): Repo {
  return {
    head: HEAD,
    files: {
      "README.md": { content: b64("hello"), lastCommitId: "c1" },
      "bin/run.sh": { content: b64("#!sh"), lastCommitId: "c2", exec: true },
      "logo.png": {
        content: Buffer.from([0x89, 0x00, 0xff]).toString("base64"),
        lastCommitId: "c3",
      },
      "big.txt": { content: b64("x"), lastCommitId: "c4", size: 300_000 },
      "lib/class.rb": { content: b64("class A; end"), lastCommitId: "c5" },
      "link.txt": { content: b64("README.md"), lastCommitId: "c6" },
      "p1.txt": { content: b64("x".repeat(100 * 1024)), lastCommitId: "d1" },
      "p2.txt": { content: b64("y".repeat(92 * 1024)), lastCommitId: "d2" },
      "p3.txt": { content: b64("z"), lastCommitId: "d3" },
      "p4.txt": { content: b64("w".repeat(92 * 1024 + 1)), lastCommitId: "d4" },
    },
    modes: {},
    extra: [],
    hidden: [],
    commit: {
      status: 201,
      body: JSON.stringify({
        id: "newcommit",
        parent_ids: [HEAD],
        web_url: "https://gitlab.com/c",
      }),
    },
  };
}

/** What the fake GitLab answers each request with, for the repository `world` returns. */
export function gitlabReply(world: () => Repo): (req: RecordedRequest) => StubReply | undefined {
  return (req: RecordedRequest) => {
    const url = new URL(req.url);
    const path = url.pathname.replace("/api/v4/projects/group%2Frepo", "");
    if (path === "/repository/tree" && req.method === "GET") {
      const dir = url.searchParams.get("path") ?? "";
      const perPage = Number(url.searchParams.get("per_page") ?? "20");
      const page = Number(url.searchParams.get("page") ?? "1");
      const dirOf = (p: string): string => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
      const entries = [
        ...Object.entries(world().files)
          .filter(([p]) => !world().hidden.includes(p))
          .map(([p, f]) => ({
            path: p,
            type: "blob",
            mode: world().modes[p] ?? (f.exec === true ? "100755" : "100644"),
          })),
        ...world().extra,
      ].filter((e) => dirOf(e.path) === dir);
      if (entries.length === 0 && dir !== "") return { status: 404, body: "{}" };
      const slice = entries.slice((page - 1) * perPage, page * perPage);
      return JSON.stringify(slice.map((e) => ({ id: "x", name: e.path.split("/").at(-1), ...e })));
    }
    if (path.startsWith("/repository/branches/")) {
      const name = decodeURIComponent(path.slice("/repository/branches/".length));
      return name === "gone"
        ? { status: 404, body: "{}" }
        : JSON.stringify({ commit: { id: world().head } });
    }
    if (path.startsWith("/repository/commits/") && req.method === "GET") {
      return JSON.stringify({ id: world().head });
    }
    if (path === "/repository/commits" && req.method === "POST") return world().commit;
    if (path.startsWith("/repository/files/")) {
      const encoded = path.slice("/repository/files/".length);
      const file = world().files[decodeURIComponent(encoded)];
      if (file === undefined) return { status: 404, body: "{}" };
      return JSON.stringify({
        content: file.content,
        last_commit_id: file.lastCommitId,
        execute_filemode: file.exec === true,
        size: file.size ?? Buffer.from(file.content, "base64").length,
        encoding: "base64",
      });
    }
    return undefined;
  };
}
