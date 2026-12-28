import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  approvedStandaloneWrite,
  captureStandaloneTools,
  captureTools,
  errorOf,
  withEnv,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { registerSonarqubeTools } from "../src/tools.ts";
import { cleanup, cloud, HOTSPOT, ISSUE, ISSUE_AFTER, serve } from "./support.ts";

beforeEach(() => {
  resetConnectorModeForTests();
});

afterEach(cleanup);

const ACK = { hotspotKey: "HS1", status: "REVIEWED", resolution: "ACKNOWLEDGED" };
const NOT_VALID = "SONARQUBE_URL is not a valid URL";

describe("ACKNOWLEDGED on SonarQube Cloud", () => {
  beforeEach(() => {
    setConnectorMode("gateway");
  });

  for (const host of ["sonarcloud.io", "sonarqube.us", "sonarqube.au"]) {
    it(`is refused on ${host}, sending nothing`, async () => {
      const tools = captureTools(registerSonarqubeTools);
      const stub = serve(JSON.stringify(HOTSPOT));
      await cloud(
        async () => {
          await expect(tools.call("sonarqube_hotspot_review", ACK)).rejects.toThrow(
            "resolution ACKNOWLEDGED is not available on SonarQube Cloud (sonarcloud.io, sonarqube.us, sonarqube.au)",
          );
        },
        { SONARQUBE_URL: `https://${host}/` },
      );
      expect(stub.calls).toEqual([]);
    });
  }

  it("is still sent to a self-hosted server", async () => {
    const tools = captureTools(registerSonarqubeTools);
    const stub = serve(JSON.stringify(HOTSPOT));
    await cloud(
      async () => {
        await tools.call("sonarqube_hotspot_review", ACK);
      },
      { SONARQUBE_URL: "https://sonar.example.com" },
    );
    expect(stub.calls.length).toBeGreaterThan(0);
  });
});

describe("an unparseable SONARQUBE_URL", () => {
  it("is refused by name in gateway mode, sending nothing", async () => {
    setConnectorMode("gateway");
    const tools = captureTools(registerSonarqubeTools);
    const stub = serve("{}");
    await cloud(
      async () => {
        const e = await errorOf(
          tools.call("sonarqube_issue_transition", { issueKey: "AX1", transition: "accept" }),
        );
        expect(e.message).toBe(`${NOT_VALID}; nothing was sent`);
        const h = await errorOf(
          tools.call("sonarqube_hotspot_review", { hotspotKey: "HS1", status: "TO_REVIEW" }),
        );
        expect(h.message).toBe(`${NOT_VALID}; nothing was sent`);
      },
      { SONARQUBE_URL: "not a url" },
    );
    expect(stub.calls).toEqual([]);
  });

  it("is refused before the prompt in standalone mode", async () => {
    setConnectorMode("standalone");
    const stub = serve("{}");
    let s: ReturnType<typeof captureStandaloneTools> | undefined;
    await withEnv({ NIMBUS_MCP_SONARQUBE_WRITE_SCOPE: "issue:AX1" }, () => {
      s = captureStandaloneTools(registerSonarqubeTools, { elicitation: true });
    });
    await cloud(
      async () => {
        expect(
          await s?.tools.callJson("sonarqube_issue_transition", {
            issueKey: "AX1",
            transition: "accept",
          }),
        ).toMatchObject({ ok: false, error: expect.stringContaining(NOT_VALID) });
      },
      { SONARQUBE_URL: "not a url" },
    );
    expect(s?.prompts).toEqual([]);
    expect(stub.calls).toEqual([]);
  });
});

describe("the pre-state rule (always present, string or null, capped at 64)", () => {
  beforeEach(() => {
    setConnectorMode("standalone");
  });

  it("records an absent issue resolution as null and caps long strings", async () => {
    const odd = { ...ISSUE, status: "S".repeat(100), issueStatus: 5 };
    serve((req) =>
      req.method === "GET"
        ? JSON.stringify({ issues: [odd] })
        : JSON.stringify({ issue: ISSUE_AFTER }),
    );
    let written: Awaited<ReturnType<typeof approvedStandaloneWrite>> | undefined;
    await cloud(async () => {
      written = await approvedStandaloneWrite(
        registerSonarqubeTools,
        { NIMBUS_MCP_SONARQUBE_WRITE_SCOPE: "issue:AX1" },
        "sonarqube_issue_transition",
        { issueKey: "AX1", transition: "accept" },
      );
    });
    expect(written?.audit.find((e) => e.outcome === "executed")?.detail["preState"]).toEqual({
      issueStatus: null,
      status: "S".repeat(64),
      resolution: null,
    });
  });

  it("caps a hotspot status and resolution", async () => {
    serve((req) =>
      req.method === "POST"
        ? { status: 204, body: "" }
        : JSON.stringify({ ...HOTSPOT, status: "T".repeat(90), resolution: "R".repeat(90) }),
    );
    let written: Awaited<ReturnType<typeof approvedStandaloneWrite>> | undefined;
    await cloud(async () => {
      written = await approvedStandaloneWrite(
        registerSonarqubeTools,
        { NIMBUS_MCP_SONARQUBE_WRITE_SCOPE: "hotspot:HS1" },
        "sonarqube_hotspot_review",
        { hotspotKey: "HS1", status: "TO_REVIEW" },
      );
    });
    expect(written?.audit.find((e) => e.outcome === "executed")?.detail["preState"]).toEqual({
      status: "T".repeat(64),
      resolution: "R".repeat(64),
    });
  });
});
