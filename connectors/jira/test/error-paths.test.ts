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
import { registerJiraTools, resetJiraCloudIdCacheForTests } from "../src/tools.ts";

// Failure paths that the happy-path files do not reach: the 3xx statuses `guardedFetch` does not
// treat as redirects, a base URL that is no URL, a tenant_info body that is not JSON, and a failed
// read or action reply. Every one must fail closed with a message that names what went wrong.

const SITE = "https://acme.atlassian.net";
const SITE_ENV = {
  JIRA_BASE_URL: SITE,
  JIRA_EMAIL: "dev@acme.io",
  JIRA_API_TOKEN: "jira-token",
};
const CLOUD_ID = "0a1b2c3d-4e5f-6789-abcd-ef0123456789";

let http: FetchStub | undefined;

function serve(reply: StubReply | Parameters<typeof stubFetch>[0]): FetchStub {
  http?.restore();
  http = stubFetch(reply);
  return http;
}

beforeEach(() => {
  resetConnectorModeForTests();
  resetJiraCloudIdCacheForTests();
});

afterEach(() => {
  http?.restore();
  http = undefined;
  resetConnectorModeForTests();
});

describe("jira cloud id discovery failures", () => {
  let tools: CapturedTools;

  beforeEach(() => {
    setConnectorMode("gateway");
    tools = captureTools(registerJiraTools);
  });

  it("refuses a 300 from tenant_info, which guardedFetch hands back rather than follows", async () => {
    const stub = serve({ status: 300 });
    await withEnv({ ...SITE_ENV, JIRA_CLOUD_ID: undefined }, async () => {
      await expect(tools.call("jira_ops_alert_get", { alertId: "A1" })).rejects.toThrow(
        "Jira tenant_info answered 300 with a redirect; refused",
      );
    });
    expect(stub.calls).toHaveLength(1);
  });

  it("refuses a 300 from the ops host", async () => {
    const stub = serve({ status: 300 });
    await withEnv({ ...SITE_ENV, JIRA_CLOUD_ID: CLOUD_ID }, async () => {
      await expect(tools.call("jira_ops_alert_get", { alertId: "A1" })).rejects.toThrow(
        "Jira Operations answered 300 with a redirect; refused",
      );
    });
    expect(stub.calls).toHaveLength(1);
  });

  it("treats a base URL that does not parse as no Atlassian Cloud site, and sends nothing", async () => {
    const stub = serve("{}");
    await withEnv({ ...SITE_ENV, JIRA_BASE_URL: "http://", JIRA_CLOUD_ID: undefined }, async () => {
      await expect(tools.call("jira_ops_alert_get", { alertId: "A1" })).rejects.toThrow(
        "JIRA_CLOUD_ID is required: JIRA_BASE_URL is not an *.atlassian.net site",
      );
    });
    expect(stub.calls).toEqual([]);
  });

  it("tells the owner to set JIRA_CLOUD_ID when tenant_info answers with something that is not JSON", async () => {
    const stub = serve({ status: 200, body: "<html>login</html>" });
    await withEnv({ ...SITE_ENV, JIRA_CLOUD_ID: undefined }, async () => {
      await expect(tools.call("jira_ops_alert_get", { alertId: "A1" })).rejects.toThrow(
        "Jira tenant_info was not JSON; set JIRA_CLOUD_ID to the site's cloud id",
      );
    });
    expect(stub.calls).toHaveLength(1);
  });
});

describe("jira failed replies", () => {
  it("an alert action the ops host refuses throws its status and the start of the body", async () => {
    setConnectorMode("gateway");
    const tools = captureTools(registerJiraTools);
    serve({ status: 500, body: `boom-${"x".repeat(600)}` });
    await withEnv({ ...SITE_ENV, JIRA_CLOUD_ID: CLOUD_ID }, async () => {
      let message = "";
      try {
        await tools.call("jira_ops_alert_acknowledge", { alertId: "A1" });
      } catch (e) {
        message = e instanceof Error ? e.message : String(e);
      }
      // The body is cut at 400 characters so a hostile reply cannot flood the log.
      expect(message).toBe(`Jira Operations 500: boom-${"x".repeat(400 - "boom-".length)}`);
    });
  });

  describe("the assignee read before an assignment (standalone mode)", () => {
    let dir: string;
    let auditLog: string;

    beforeEach(() => {
      setConnectorMode("standalone");
      dir = mkdtempSync(join(tmpdir(), "nimbus-jira-assign-"));
      auditLog = join(dir, "audit.jsonl");
    });

    afterEach(() => {
      rmSync(dir, { recursive: true, force: true });
    });

    it("records captureFailed with Jira's status when the issue cannot be read, and still assigns", async () => {
      let standalone: CapturedTools | undefined;
      await withEnv(
        { NIMBUS_MCP_JIRA_WRITE_SCOPE: "issue:ENG-7", NIMBUS_MCP_AUDIT_LOG: auditLog },
        () => {
          standalone = captureStandaloneTools(registerJiraTools, { elicitation: true }).tools;
        },
      );
      const stub = serve((req) =>
        req.method === "GET"
          ? { status: 404, body: "Issue does not exist" }
          : { status: 204, body: "" },
      );
      await withEnv(SITE_ENV, async () => {
        await standalone?.call("jira_issue_assign", { issueKey: "ENG-7", accountId: null });
      });
      expect(stub.calls.map((c) => c.method)).toEqual(["GET", "PUT"]);
      const executed = readFileSync(auditLog, "utf8")
        .trim()
        .split("\n")
        .map(
          (l) =>
            (JSON.parse(l) as { entry: { outcome: string; detail: Record<string, unknown> } })
              .entry,
        )
        .find((e) => e.outcome === "executed");
      expect(executed?.detail["preState"]).toEqual({
        captureFailed: "Jira 404: Issue does not exist",
      });
    });
  });
});
