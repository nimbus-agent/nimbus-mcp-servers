import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  approvedStandaloneWrite,
  type FetchStub,
  stubFetch,
  withEnv,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { registerPagerdutyTools } from "../src/tools.ts";

const INCIDENT = {
  incident: {
    status: "triggered",
    assignments: [{ assignee: { id: "U1" } }],
    escalation_level: 2,
    escalation_policy: { id: "EP1" },
  },
};

let http: FetchStub | undefined;

beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("standalone");
});

afterEach(() => {
  http?.restore();
  http = undefined;
  resetConnectorModeForTests();
});

/** Acknowledge incident P1 in standalone mode, with `reply` answering the pre-state read. */
function acknowledge(reply: string | { status: number; body: string }) {
  http = stubFetch((req) => (req.method === "GET" ? reply : "{}"));
  return withEnv(
    { PAGERDUTY_API_TOKEN: "pd-token", PAGERDUTY_FROM_EMAIL: "oncall@example.com" },
    () =>
      approvedStandaloneWrite(
        registerPagerdutyTools,
        { NIMBUS_MCP_PAGERDUTY_WRITE_SCOPE: "incident:P1" },
        "pd_incident_acknowledge",
        { incidentId: "P1" },
      ),
  );
}

describe("pagerduty writes capture the incident first (standalone mode)", () => {
  it("audits the status, assignments, escalation level and policy it read", async () => {
    const done = await acknowledge(JSON.stringify(INCIDENT));
    expect(http?.calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "GET https://api.pagerduty.com/incidents/P1",
      "PUT https://api.pagerduty.com/incidents/P1",
    ]);
    expect(done.audit.find((e) => e.outcome === "executed")?.detail["preState"]).toEqual({
      id: "P1",
      status: "triggered",
      assignments: [{ assignee: { id: "U1" } }],
      escalation_level: 2,
      escalation_policy: { id: "EP1" },
    });
  });

  it("records a null escalation level for an incident with none, and reads a bare reply as empty", async () => {
    const done = await acknowledge("null");
    expect(done.audit.find((e) => e.outcome === "executed")?.detail["preState"]).toEqual({
      id: "P1",
      escalation_level: null,
    });
  });

  it("still writes when the read is refused, and audits why the pre-state is missing", async () => {
    const done = await acknowledge({ status: 404, body: "no such incident" });
    expect(http?.calls.map((c) => c.method)).toEqual(["GET", "PUT"]);
    expect(done.audit.find((e) => e.outcome === "executed")?.detail["preState"]).toEqual({
      captureFailed: "PagerDuty pre-state 404: no such incident",
    });
  });
});
