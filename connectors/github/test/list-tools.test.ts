import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  type CapturedTools,
  captureTools,
  type FetchStub,
  stubFetch,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { registerGithubTools } from "../src/tools.ts";

let tools: CapturedTools;
let fetchStub: FetchStub;

beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
  process.env["GITHUB_PAT"] = "ghp_test";
  fetchStub = stubFetch("[]");
  tools = captureTools(registerGithubTools);
});

afterEach(() => {
  fetchStub.restore();
  delete process.env["GITHUB_PAT"];
  resetConnectorModeForTests();
});

/** The one URL a tool call requested. */
async function urlOf(name: string, args: Record<string, unknown>): Promise<string> {
  await tools.call(name, args);
  return fetchStub.only.url;
}

const REPO = { owner: "acme-co", repo: "api.v2" };

describe("github list tools build GitHub's paged query, in a stable parameter order", () => {
  it("github_repo_list: per_page (default 30), then sort and affiliation", async () => {
    expect(await urlOf("github_repo_list", {})).toBe(
      "https://api.github.com/user/repos?per_page=30&sort=updated&affiliation=owner%2Ccollaborator%2Corganization_member",
    );
  });

  it("github_repo_list: an explicit page follows per_page", async () => {
    expect(await urlOf("github_repo_list", { perPage: 5, page: 2 })).toBe(
      "https://api.github.com/user/repos?per_page=5&page=2&sort=updated&affiliation=owner%2Ccollaborator%2Corganization_member",
    );
  });

  it("github_pr_list: state (default open) first, newest activity first", async () => {
    expect(await urlOf("github_pr_list", REPO)).toBe(
      "https://api.github.com/repos/acme-co/api.v2/pulls?state=open&per_page=30&sort=updated&direction=desc",
    );
    fetchStub.calls.length = 0;
    expect(await urlOf("github_pr_list", { ...REPO, state: "all", perPage: 50, page: 3 })).toBe(
      "https://api.github.com/repos/acme-co/api.v2/pulls?state=all&per_page=50&page=3&sort=updated&direction=desc",
    );
  });

  it("github_issue_list: the same query as the PR list, against issues", async () => {
    expect(await urlOf("github_issue_list", { ...REPO, state: "closed", page: 4 })).toBe(
      "https://api.github.com/repos/acme-co/api.v2/issues?state=closed&per_page=30&page=4&sort=updated&direction=desc",
    );
  });

  it("github_ci_runs: paging only", async () => {
    expect(await urlOf("github_ci_runs", REPO)).toBe(
      "https://api.github.com/repos/acme-co/api.v2/actions/runs?per_page=30",
    );
    fetchStub.calls.length = 0;
    expect(await urlOf("github_ci_runs", { ...REPO, perPage: 100, page: 2 })).toBe(
      "https://api.github.com/repos/acme-co/api.v2/actions/runs?per_page=100&page=2",
    );
  });
});

describe("a GitHub read answered with an HTML page and status 200", () => {
  // What a GitHub Enterprise server behind an expired SSO session, or a proxy, answers. Eight read
  // tools returned `null` for it, a success.
  const PAGE = "<!DOCTYPE html>\n<html><body>Sign in to GitHub Enterprise</body></html>";
  const SAID =
    "GitHub answered with an HTML page where JSON was expected. That is usually a sign-in or " +
    "proxy page: check the address, and that the credential is still valid.";

  it("is an error that names the cause and repeats none of the page", async () => {
    fetchStub.restore();
    fetchStub = stubFetch(PAGE);
    for (const [tool, args] of [
      ["github_repo_list", {}],
      ["github_repo_get", REPO],
      ["github_pr_list", REPO],
      ["github_pr_get", { ...REPO, pullNumber: 4 }],
      ["github_issue_list", REPO],
      ["github_issue_get", { ...REPO, issueNumber: 4 }],
      ["github_ci_runs", REPO],
      ["github_ci_run_get", { ...REPO, runId: 4 }],
    ] as const) {
      const failure = await tools.call(tool, args).then(
        () => undefined,
        (err: unknown) => err,
      );
      expect(`${tool}: ${(failure as Error | undefined)?.message ?? "resolved"}`).toBe(
        `${tool}: ${SAID}`,
      );
    }
  });

  it("leaves a write's answer alone: the request was sent, so it is not reported as failed", async () => {
    fetchStub.restore();
    fetchStub = stubFetch(PAGE);
    await tools.call("github_issue_create", { ...REPO, title: "t" });
    expect(fetchStub.only.method).toBe("POST");
  });
});
