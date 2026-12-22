// A fake repository shared by the GitHub commit tool tests.

import type {
  FetchStub,
  RecordedRequest,
  StubReply,
} from "../../../scripts/connector-tool-harness.ts";

const API = "https://api.github.com";
export const REPO = `${API}/repos/acme/api`;
export const HEAD = "a".repeat(40);
export const ROOT_TREE = "1".repeat(40);
export const SRC_TREE = "2".repeat(40);
const b64 = (text: string): string => Buffer.from(text, "utf8").toString("base64");

export type Repo = {
  head: string;
  rootEntries: unknown[];
  truncatedRoot: boolean;
  blobs: Record<string, string>;
  patch: StubReply;
  blobStatus: number;
};

export const line = (r: RecordedRequest): string => `${r.method} ${r.url.slice(REPO.length)}`;
export const posts = (s: FetchStub): RecordedRequest[] =>
  s.calls.filter((c) => c.method === "POST" || c.method === "PATCH");

export const BASE = { owner: "acme", repo: "api", branch: "main" };

export function freshRepo(): Repo {
  return {
    head: HEAD,
    truncatedRoot: false,
    rootEntries: [
      { path: "README.md", mode: "100644", type: "blob", sha: "r1", size: 5 },
      { path: "run.sh", mode: "100755", type: "blob", sha: "r2", size: 4 },
      { path: "link", mode: "120000", type: "blob", sha: "r3", size: 4 },
      { path: "vendor", mode: "160000", type: "commit", sha: "r4" },
      { path: "logo.png", mode: "100644", type: "blob", sha: "r5", size: 4 },
      { path: "big.txt", mode: "100644", type: "blob", sha: "r6", size: 300_000 },
      { path: "p1.txt", mode: "100644", type: "blob", sha: "p1", size: 100 * 1024 },
      { path: "p2.txt", mode: "100644", type: "blob", sha: "p2", size: 92 * 1024 },
      { path: "p3.txt", mode: "100644", type: "blob", sha: "p3", size: 1 },
      { path: "p4.txt", mode: "100644", type: "blob", sha: "p4", size: 92 * 1024 + 1 },
      { path: "src", mode: "040000", type: "tree", sha: SRC_TREE },
    ],
    blobs: {
      r1: b64("hello"),
      r2: b64("#!sh"),
      r5: Buffer.from([0x89, 0x50, 0x00, 0xff]).toString("base64"),
      a1: b64("export {}"),
      p1: b64("x".repeat(100 * 1024)),
      p2: b64("y".repeat(92 * 1024)),
      p3: b64("z"),
      p4: b64("w".repeat(92 * 1024 + 1)),
    },
    patch: "{}",
    blobStatus: 200,
  };
}

/** What the fake GitHub answers each request with, for the repository `world` returns. */
export function githubReply(world: () => Repo): (req: RecordedRequest) => StubReply | undefined {
  let nextBlob = 0;
  return (req: RecordedRequest) => {
    const path = req.url.slice(REPO.length);
    const key = `${req.method} ${path}`;
    if (key === "GET /commits/refs/heads/main" || key === "GET /commits/refs/heads/feature/x") {
      return world().head;
    }
    if (key === "GET /commits/refs/heads/gone") return { status: 404, body: "{}" };
    if (key === `GET /git/commits/${world().head}`)
      return JSON.stringify({ tree: { sha: ROOT_TREE } });
    if (key === `GET /git/trees/${ROOT_TREE}`) {
      return JSON.stringify({ tree: world().rootEntries, truncated: world().truncatedRoot });
    }
    if (key === `GET /git/trees/${SRC_TREE}`) {
      return JSON.stringify({
        tree: [{ path: "a.ts", mode: "100644", type: "blob", sha: "a1", size: 9 }],
      });
    }
    const blob = /^GET \/git\/blobs\/(\w+)$/.exec(key);
    if (blob !== null) {
      const content = world().blobs[blob[1] ?? ""];
      return content === undefined
        ? { status: 404, body: "{}" }
        : JSON.stringify({ encoding: "base64", content });
    }
    if (key === "POST /git/blobs") {
      nextBlob += 1;
      return { status: world().blobStatus, body: JSON.stringify({ sha: `nb${String(nextBlob)}` }) };
    }
    if (key === "POST /git/trees") return JSON.stringify({ sha: "nt" });
    if (key === "POST /git/commits") return JSON.stringify({ sha: "nc" });
    if (key.startsWith("PATCH /git/refs/heads/")) return world().patch;
    return undefined;
  };
}
