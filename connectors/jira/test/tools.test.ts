import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type CapturedTools,
  captureStandaloneTools,
  captureTools,
  type FetchStub,
  type StubReply,
  stubFetch,
  withEnv,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { JIRA_TOOL_NAMES, registerJiraTools } from "../src/tools.ts";
import { BASIC, onSite, SITE } from "./tools-fixtures.ts";

let tools: CapturedTools;
let http: FetchStub | undefined;

function serve(reply: StubReply): FetchStub {
  http?.restore();
  http = stubFetch(reply);
  return http;
}

/** Call `name` on the configured site and return the single request it made. */
async function request(name: string, args: Record<string, unknown>, reply: StubReply = "{}") {
  const stub = serve(reply);
  await onSite(async () => {
    await tools.call(name, args);
  });
  return stub.only;
}

function adf(text: string): unknown {
  return {
    type: "doc",
    version: 1,
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
  tools = captureTools(registerJiraTools);
});

afterEach(() => {
  http?.restore();
  http = undefined;
  resetConnectorModeForTests();
});

describe("jira tools", () => {
  it("registers exactly JIRA_TOOL_NAMES, in order", () => {
    expect(tools.registrationOrder()).toEqual([...JIRA_TOOL_NAMES]);
  });

  // Atlassian removed POST /rest/api/3/search (410 Gone) for the enhanced /search/jql, which pages
  // by nextPageToken, has no startAt, and refuses an unbounded query such as `order by updated DESC`.
  it("issue_list POSTs the enhanced JQL search with a bounded default, Basic auth and a JSON body", async () => {
    const req = await request("jira_issue_list", {});
    expect(req.method).toBe("POST");
    expect(req.url).toBe(`${SITE}/rest/api/3/search/jql`);
    expect(req.headers["authorization"]).toBe(BASIC);
    expect(req.headers["content-type"]).toBe("application/json");
    expect(JSON.parse(req.body ?? "null")).toEqual({
      jql: "updated >= -30d ORDER BY updated DESC",
      maxResults: 50,
      fields: ["summary", "description", "updated", "status", "issuetype", "priority", "assignee"],
    });
  });

  it("issue_list passes the caller's JQL and page token, and never a startAt", async () => {
    const req = await request("jira_issue_list", {
      jql: "project = OPS",
      nextPageToken: "tok-2",
      maxResults: 10,
    });
    const body = JSON.parse(req.body ?? "null") as Record<string, unknown>;
    expect(body).toMatchObject({ jql: "project = OPS", nextPageToken: "tok-2", maxResults: 10 });
    expect(body).not.toHaveProperty("startAt");
  });

  it("issue_get GETs one issue with its comment field", async () => {
    const req = await request("jira_issue_get", { issueKey: "OPS-1" });
    expect(req.method).toBe("GET");
    expect(req.url).toBe(
      `${SITE}/rest/api/3/issue/OPS-1?fields=summary,description,updated,status,issuetype,priority,assignee,comment`,
    );
    // No body, so no Content-Type is claimed.
    expect(req.headers["content-type"]).toBeUndefined();
  });

  it("issue_create defaults the type to Task and sends no description when none is given", async () => {
    const req = await request(
      "jira_issue_create",
      { projectKey: "OPS", summary: "Rotate keys" },
      '{"key":"OPS-7"}',
    );
    expect(req.url).toBe(`${SITE}/rest/api/3/issue`);
    expect(JSON.parse(req.body ?? "null")).toEqual({
      fields: { project: { key: "OPS" }, summary: "Rotate keys", issuetype: { name: "Task" } },
    });
  });

  it("issue_create sends the description as ADF and the requested issue type", async () => {
    const req = await request("jira_issue_create", {
      projectKey: "OPS",
      summary: "Outage",
      description: "Pager fired at 02:00",
      issueTypeName: "Bug",
    });
    expect(JSON.parse(req.body ?? "null")).toEqual({
      fields: {
        project: { key: "OPS" },
        summary: "Outage",
        issuetype: { name: "Bug" },
        description: adf("Pager fired at 02:00"),
      },
    });
  });

  it("issue_create returns Jira's created issue", async () => {
    serve('{"id":"10007","key":"OPS-7"}');
    await onSite(async () => {
      expect(
        await tools.callJson("jira_issue_create", { projectKey: "OPS", summary: "s" }),
      ).toEqual({ id: "10007", key: "OPS-7" });
    });
  });

  it("issue_update PUTs only the fields given and reports the key", async () => {
    const summaryOnly = await request("jira_issue_update", { issueKey: "OPS-7", summary: "New" });
    expect(summaryOnly.method).toBe("PUT");
    expect(summaryOnly.url).toBe(`${SITE}/rest/api/3/issue/OPS-7`);
    expect(JSON.parse(summaryOnly.body ?? "null")).toEqual({ fields: { summary: "New" } });

    const descriptionOnly = await request("jira_issue_update", {
      issueKey: "OPS-7",
      description: "",
    });
    expect(JSON.parse(descriptionOnly.body ?? "null")).toEqual({
      fields: { description: adf("") },
    });

    serve({ status: 204, body: "" });
    await onSite(async () => {
      expect(
        await tools.callJson("jira_issue_update", {
          issueKey: "OPS-7",
          summary: "S",
          description: "D",
        }),
      ).toEqual({ ok: true, issueKey: "OPS-7" });
    });
    expect(JSON.parse(http?.only.body ?? "null")).toEqual({
      fields: { summary: "S", description: adf("D") },
    });
  });

  it("issue_update refuses an update with nothing to change, before any request", async () => {
    const stub = serve("{}");
    await onSite(async () => {
      await expect(tools.call("jira_issue_update", { issueKey: "OPS-7" })).rejects.toThrow(
        "Provide summary and/or description to update",
      );
    });
    expect(stub.calls).toEqual([]);
  });

  it("issue_update throws Jira's status and body when the update is refused", async () => {
    serve({ status: 400, body: '{"errors":{"summary":"too long"}}' });
    await onSite(async () => {
      await expect(
        tools.call("jira_issue_update", { issueKey: "OPS-7", summary: "x" }),
      ).rejects.toThrow('Jira 400: {"errors":{"summary":"too long"}}');
    });
  });

  it("comment_add POSTs the comment as ADF to the issue", async () => {
    const req = await request("jira_comment_add", { issueKey: "OPS-7", body: "Fixed in 1.2" });
    expect(req.method).toBe("POST");
    expect(req.url).toBe(`${SITE}/rest/api/3/issue/OPS-7/comment`);
    expect(JSON.parse(req.body ?? "null")).toEqual({ body: adf("Fixed in 1.2") });
  });

  it("board_list and sprint_list page through the agile API", async () => {
    expect((await request("jira_board_list", {})).url).toBe(
      `${SITE}/rest/agile/1.0/board?startAt=0&maxResults=50`,
    );
    expect((await request("jira_board_list", { startAt: 5, maxResults: 2 })).url).toBe(
      `${SITE}/rest/agile/1.0/board?startAt=5&maxResults=2`,
    );
    expect((await request("jira_sprint_list", { boardId: 12 })).url).toBe(
      `${SITE}/rest/agile/1.0/board/12/sprint?startAt=0&maxResults=50`,
    );
    expect(
      (await request("jira_sprint_list", { boardId: 12, startAt: 3, maxResults: 4 })).url,
    ).toBe(`${SITE}/rest/agile/1.0/board/12/sprint?startAt=3&maxResults=4`);
  });

  it("epic_list searches the project's epics", async () => {
    const req = await request("jira_epic_list", { projectKey: "OPS", maxResults: 5 });
    expect(req.url).toBe(`${SITE}/rest/api/3/search/jql`);
    expect(JSON.parse(req.body ?? "null")).toEqual({
      jql: "project = OPS AND issuetype = Epic ORDER BY updated DESC",
      maxResults: 5,
      fields: ["summary", "updated", "status"],
    });
  });

  it("epic_list takes a project key or numeric id, never JQL, before any request", async () => {
    // The key is spliced into `project = <key> AND ...`; anything but a key or an id would widen
    // the search beyond that project.
    expect(
      JSON.parse((await request("jira_epic_list", { projectKey: "AB_1" })).body ?? "null").jql,
    ).toBe("project = AB_1 AND issuetype = Epic ORDER BY updated DESC");
    expect(
      JSON.parse((await request("jira_epic_list", { projectKey: "10000" })).body ?? "null").jql,
    ).toBe("project = 10000 AND issuetype = Epic ORDER BY updated DESC");
    const stub = serve("{}");
    await onSite(async () => {
      for (const projectKey of ["OPS OR project = HR", "OPS) OR (1 = 1", 'OPS"', "1OPS", "OPS-1"]) {
        await expect(tools.call("jira_epic_list", { projectKey })).rejects.toThrow(
          "a Jira project key is a letter then letters, digits or '_', or a numeric project id",
        );
      }
    });
    expect(stub.calls).toEqual([]);
  });

  it("surfaces a failed read with its status, and an unparseable success by name", async () => {
    serve({ status: 401, body: "Unauthorized" });
    await onSite(async () => {
      await expect(tools.call("jira_board_list", {})).rejects.toThrow("Jira 401: Unauthorized");
    });
    serve("<html>maintenance</html>");
    await onSite(async () => {
      await expect(tools.call("jira_sprint_list", { boardId: 1 })).rejects.toThrow(
        "Jira: invalid JSON from sprint list",
      );
    });
  });

  it("names the missing variable and sends nothing when the site is not configured", async () => {
    const stub = serve("{}");
    for (const [missing, env] of [
      ["JIRA_BASE_URL", { JIRA_BASE_URL: undefined, JIRA_EMAIL: "e", JIRA_API_TOKEN: "t" }],
      ["JIRA_EMAIL", { JIRA_BASE_URL: SITE, JIRA_EMAIL: " ", JIRA_API_TOKEN: "t" }],
      ["JIRA_API_TOKEN", { JIRA_BASE_URL: SITE, JIRA_EMAIL: "e", JIRA_API_TOKEN: undefined }],
    ] as const) {
      await withEnv(env, async () => {
        await expect(tools.call("jira_issue_get", { issueKey: "OPS-1" })).rejects.toThrow(
          `${missing} is not set`,
        );
      });
    }
    expect(stub.calls).toEqual([]);
  });

  it("keeps an explicit http:// base URL as given", async () => {
    const stub = serve("{}");
    await withEnv(
      { JIRA_BASE_URL: "http://jira.internal:8080//", JIRA_EMAIL: "e", JIRA_API_TOKEN: "t" },
      async () => {
        await tools.call("jira_board_list", {});
      },
    );
    expect(stub.only.url).toBe(
      "http://jira.internal:8080/rest/agile/1.0/board?startAt=0&maxResults=50",
    );
  });
});

describe("jira transitions", () => {
  const TRANSITIONS = '{"transitions":[{"id":"31","name":"Done","to":{"name":"Done"}}]}';

  it("transitions_list GETs the issue's transitions with their fields expanded", async () => {
    const req = await request("jira_issue_transitions_list", { issueKey: "OPS-1" }, TRANSITIONS);
    expect(`${req.method} ${req.url}`).toBe(
      `GET ${SITE}/rest/api/3/issue/OPS-1/transitions?expand=transitions.fields`,
    );
  });

  it("transition POSTs the transition id and reports it", async () => {
    const stub = serve({ status: 204, body: "" });
    await onSite(async () => {
      expect(
        await tools.callJson("jira_issue_transition", { issueKey: "OPS-7", transitionId: "31" }),
      ).toEqual({ ok: true, issueKey: "OPS-7", transitionId: "31" });
    });
    expect(`${stub.only.method} ${stub.only.url}`).toBe(
      `POST ${SITE}/rest/api/3/issue/OPS-7/transitions`,
    );
    expect(JSON.parse(stub.only.body ?? "null")).toEqual({ transition: { id: "31" } });
    expect(stub.only.headers["authorization"]).toBe(BASIC);
  });

  it("transition throws Jira's status and body when the workflow refuses it", async () => {
    serve({ status: 400, body: '{"errorMessages":["Transition is not valid"]}' });
    await onSite(async () => {
      await expect(
        tools.call("jira_issue_transition", { issueKey: "OPS-7", transitionId: "99" }),
      ).rejects.toThrow('Jira 400: {"errorMessages":["Transition is not valid"]}');
    });
  });

  it("transition refuses a transition id that is not a number, before any request", async () => {
    const stub = serve("{}");
    await onSite(async () => {
      for (const transitionId of ["", "abc", "3 1", "31/../x", "1".repeat(21)]) {
        await expect(
          tools.call("jira_issue_transition", { issueKey: "OPS-7", transitionId }),
        ).rejects.toThrow();
      }
    });
    expect(stub.calls).toEqual([]);
  });

  it("transition reads the credentials before the first request", async () => {
    const stub = serve("{}");
    await expect(
      tools.call("jira_issue_transition", { issueKey: "OPS-7", transitionId: "31" }),
    ).rejects.toThrow("JIRA_BASE_URL is not set");
    expect(stub.calls).toEqual([]);
  });
});

describe("jira transition (standalone mode)", () => {
  let dir: string;
  let auditLog: string;

  beforeEach(() => {
    resetConnectorModeForTests();
    setConnectorMode("standalone");
    dir = mkdtempSync(join(tmpdir(), "nimbus-jira-audit-"));
    auditLog = join(dir, "audit.jsonl");
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("is not recoverable: the status is captured before the transition, and audited", async () => {
    let standalone: CapturedTools | undefined;
    await withEnv(
      { NIMBUS_MCP_JIRA_WRITE_SCOPE: "issue:OPS-7", NIMBUS_MCP_AUDIT_LOG: auditLog },
      () => {
        standalone = captureStandaloneTools(registerJiraTools, { elicitation: true }).tools;
      },
    );
    const stub = serve((req) =>
      req.method === "GET"
        ? '{"fields":{"status":{"name":"In Progress","id":"3"}}}'
        : { status: 204, body: "" },
    );
    await onSite(async () => {
      await standalone?.call("jira_issue_transition", { issueKey: "OPS-7", transitionId: "31" });
    });
    expect(stub.calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      `GET ${SITE}/rest/api/3/issue/OPS-7?fields=status`,
      `POST ${SITE}/rest/api/3/issue/OPS-7/transitions`,
    ]);
    const entries = readFileSync(auditLog, "utf8")
      .trim()
      .split("\n")
      .map(
        (l) =>
          (JSON.parse(l) as { entry: { outcome: string; detail: Record<string, unknown> } }).entry,
      );
    expect(entries.find((e) => e.outcome === "executed")?.detail["preState"]).toEqual({
      status: "In Progress",
    });
  });
  it("records captureFailed, not an undefined status, when the status cannot be read", async () => {
    let standalone: CapturedTools | undefined;
    await withEnv(
      { NIMBUS_MCP_JIRA_WRITE_SCOPE: "issue:OPS-7", NIMBUS_MCP_AUDIT_LOG: auditLog },
      () => {
        standalone = captureStandaloneTools(registerJiraTools, { elicitation: true }).tools;
      },
    );
    serve((req) =>
      req.method === "GET"
        ? { status: 404, body: "Issue does not exist" }
        : { status: 204, body: "" },
    );
    await onSite(async () => {
      await standalone?.call("jira_issue_transition", { issueKey: "OPS-7", transitionId: "31" });
    });
    const executed = readFileSync(auditLog, "utf8")
      .trim()
      .split(String.fromCharCode(10))
      .map(
        (l) =>
          (JSON.parse(l) as { entry: { outcome: string; detail: Record<string, unknown> } }).entry,
      )
      .find((e) => e.outcome === "executed");
    expect(executed?.detail["preState"]).toEqual({
      captureFailed: expect.stringContaining("Jira 404"),
    });
  });
});
