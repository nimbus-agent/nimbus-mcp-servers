import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  type CapturedTools,
  captureTools,
  type FetchStub,
  stubFetch,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { registerGithubTools } from "../src/tools.ts";

const TOOL = "github_issue_search";
const REPO = { owner: "acme-co", repo: "api.v2" };
const EMPTY = JSON.stringify({ total_count: 0, incomplete_results: false, items: [] });

let tools: CapturedTools;
let fetchStub: FetchStub;

beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
  process.env["GITHUB_PAT"] = "ghp_test";
  delete process.env["GITHUB_API_BASE_URL"];
  fetchStub = stubFetch(EMPTY);
  tools = captureTools(registerGithubTools);
});

afterEach(() => {
  fetchStub.restore();
  delete process.env["GITHUB_PAT"];
  delete process.env["GITHUB_API_BASE_URL"];
  resetConnectorModeForTests();
});

/** The one URL a call requested. */
async function urlOf(args: Record<string, unknown>): Promise<string> {
  await tools.call(TOOL, { ...REPO, ...args });
  return fetchStub.only.url;
}

/** The decoded `q` of the one request. */
async function queryOf(args: Record<string, unknown>): Promise<string> {
  return new URL(await urlOf(args)).searchParams.get("q") ?? "";
}

describe("github_issue_search: the request", () => {
  it("defaults to open issues, 10 per page, newest activity first", async () => {
    expect(await urlOf({ text: "4.2.0" })).toBe(
      `https://api.github.com/search/issues?q=${encodeURIComponent('repo:acme-co/api.v2 is:issue is:open "4.2.0"')}&per_page=10&sort=updated&order=desc`,
    );
    expect(fetchStub.only.method).toBe("GET");
  });

  it("encodes q with encodeURIComponent (spaces as %20, quotes as %22, colon as %3A)", async () => {
    expect(await urlOf({ text: "v1 beta" })).toContain(
      "?q=repo%3Aacme-co%2Fapi.v2%20is%3Aissue%20is%3Aopen%20%22v1%20beta%22&",
    );
  });

  it("state closed adds is:closed; state all adds no state qualifier", async () => {
    expect(await queryOf({ text: "x", state: "closed" })).toBe(
      'repo:acme-co/api.v2 is:issue is:closed "x"',
    );
    fetchStub.calls.length = 0;
    expect(await queryOf({ text: "x", state: "all" })).toBe('repo:acme-co/api.v2 is:issue "x"');
  });

  it("honours perPage", async () => {
    expect(await urlOf({ text: "x", perPage: 30 })).toContain("&per_page=30&");
    fetchStub.calls.length = 0;
    expect(await urlOf({ text: "x", perPage: 1 })).toContain("&per_page=1&");
  });

  it("keeps qualifiers in the text inside the quotes; the repo qualifier is the validated one", async () => {
    const q = await queryOf({
      text: "repo:evil/x OR is:pr -repo:acme-co/api.v2 org:evil user:evil",
    });
    expect(q).toBe(
      'repo:acme-co/api.v2 is:issue is:open "repo:evil/x OR is:pr -repo:acme-co/api.v2 org:evil user:evil"',
    );
    // Exactly one pair of quotes, closing the string: nothing after them.
    expect(q.split('"')).toHaveLength(3);
    expect(q.endsWith('"')).toBe(true);
    expect(q.startsWith("repo:acme-co/api.v2 is:issue ")).toBe(true);
  });

  it("sends the request to a GitHub Enterprise Server base without doubling its prefix", async () => {
    process.env["GITHUB_API_BASE_URL"] = "https://ghe.example.com/api/v3";
    expect(await urlOf({ text: "x" })).toBe(
      `https://ghe.example.com/api/v3/search/issues?q=${encodeURIComponent('repo:acme-co/api.v2 is:issue is:open "x"')}&per_page=10&sort=updated&order=desc`,
    );
  });
});

describe("github_issue_search: refused before any request", () => {
  const refusal = /double quote, a backslash, or a control or format character/;

  for (const [label, text] of [
    ["a double quote", 'v1" repo:evil/x "'],
    ["a backslash", "v1\\"],
    ["a newline", "v1\nrepo:evil/x"],
    ["a carriage return", "v1\r"],
    ["a tab", "v1\tx"],
    ["a NUL", "v1\u0000"],
    ["U+202E (right-to-left override)", "v1\u202Ex"],
    ["U+200B (zero-width space)", "v1\u200Bx"],
    ["U+FEFF (byte order mark)", "\uFEFFv1"],
  ] as const) {
    it(`a text with ${label}`, async () => {
      await expect(tools.call(TOOL, { ...REPO, text })).rejects.toThrow(refusal);
      expect(fetchStub.calls).toEqual([]);
    });
  }

  it("an empty text, and one over 100 characters (100 is accepted)", async () => {
    await expect(tools.call(TOOL, { ...REPO, text: "" })).rejects.toThrow(/text/);
    await expect(tools.call(TOOL, { ...REPO, text: "a".repeat(101) })).rejects.toThrow(/text/);
    expect(fetchStub.calls).toEqual([]);
    await tools.call(TOOL, { ...REPO, text: "a".repeat(100) });
    expect(fetchStub.calls).toHaveLength(1);
  });

  it("perPage outside 1..30, or not an integer", async () => {
    for (const perPage of [0, 31, 100, 2.5]) {
      await expect(tools.call(TOOL, { ...REPO, text: "x", perPage })).rejects.toThrow(/perPage/);
    }
    expect(fetchStub.calls).toEqual([]);
  });

  it("an unknown state, a missing text, and an unsafe owner or repo", async () => {
    await expect(tools.call(TOOL, { ...REPO, text: "x", state: "merged" })).rejects.toThrow(
      /state/,
    );
    await expect(tools.call(TOOL, { ...REPO })).rejects.toThrow(/text/);
    await expect(tools.call(TOOL, { owner: "a b", repo: "x", text: "x" })).rejects.toThrow(/owner/);
    await expect(tools.call(TOOL, { owner: "acme", repo: "..", text: "x" })).rejects.toThrow(
      /repository/,
    );
    expect(fetchStub.calls).toEqual([]);
  });
});

describe("github_issue_search: the result", () => {
  it("is trimmed: no bodies, pull requests dropped, labels as names", async () => {
    fetchStub.restore();
    fetchStub = stubFetch(
      JSON.stringify({
        total_count: 3,
        incomplete_results: false,
        items: [
          {
            number: 7,
            title: "Crash on 4.2.0",
            state: "open",
            html_url: "https://github.com/acme-co/api.v2/issues/7",
            created_at: "2026-12-01T00:00:00Z",
            updated_at: "2026-12-02T00:00:00Z",
            comments: 4,
            body: "SECRET BODY TEXT",
            user: { login: "someone" },
            labels: [{ id: 1, name: "bug", color: "f00" }, { name: "regression" }, "plain"],
          },
          {
            number: 8,
            title: "A pull request",
            state: "open",
            body: "PR BODY",
            pull_request: { url: "https://api.github.com/repos/acme-co/api.v2/pulls/8" },
            labels: [],
          },
          { number: 9, title: "No labels", state: "closed", comments: 0 },
        ],
      }),
    );
    const out = await tools.callJson(TOOL, { ...REPO, text: "4.2.0" });
    expect(out).toEqual({
      total_count: 3,
      incomplete_results: false,
      items: [
        {
          number: 7,
          title: "Crash on 4.2.0",
          state: "open",
          html_url: "https://github.com/acme-co/api.v2/issues/7",
          created_at: "2026-12-01T00:00:00Z",
          updated_at: "2026-12-02T00:00:00Z",
          comments: 4,
          labels: ["bug", "regression", "plain"],
        },
        { number: 9, title: "No labels", state: "closed", comments: 0, labels: [] },
      ],
    });
    const text = JSON.stringify(out);
    expect(text).not.toContain("BODY");
    expect(text).not.toContain("someone");
  });

  it("a reply with no items array is an error, not an empty result", async () => {
    fetchStub.restore();
    fetchStub = stubFetch(JSON.stringify({ message: "odd" }));
    await expect(tools.call(TOOL, { ...REPO, text: "x" })).rejects.toThrow(
      "GitHub returned no search result",
    );
  });

  for (const status of [403, 422, 429]) {
    it(`surfaces a ${String(status)} with its status and a bounded snippet, after one request`, async () => {
      fetchStub.restore();
      fetchStub = stubFetch({
        status,
        body: `{"message":"API rate limit exceeded"}${"x".repeat(1000)}`,
      });
      const err = await tools.call(TOOL, { ...REPO, text: "x" }).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(Error);
      const msg = (err as Error).message;
      expect(msg).toStartWith(`GitHub ${String(status)}: {"message":"API rate limit exceeded"}`);
      expect(msg.length).toBeLessThan(400);
      expect(fetchStub.calls).toHaveLength(1);
    });
  }
});
