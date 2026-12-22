import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  type CapturedTools,
  captureTools,
  type FetchStub,
  type StubReply,
  stubFetch,
  withEnv,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { kubecostAlert, kubecostAlertStatus } from "../src/alert.ts";
import { registerKubecostTools } from "../src/tools.ts";
import { ALERT_CONFIGS, ALERT_STATUS, EMAIL, KUBECOST_BASE, SECRETS } from "./fixtures.ts";

// The budget writes register through the consent kit, which builds them only once the mode is
// set: gateway mode, as the gateway spawns the connector.
beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
});

afterEach(() => {
  resetConnectorModeForTests();
});

let tools: CapturedTools;
let http: FetchStub | undefined;

function serve(reply: StubReply): FetchStub {
  http?.restore();
  http = stubFetch(reply);
  return http;
}

function configured<T>(fn: () => Promise<T>) {
  return withEnv({ KUBECOST_URL: KUBECOST_BASE, KUBECOST_TOKEN: undefined }, fn);
}

beforeEach(() => {
  tools = captureTools((server: never) => registerKubecostTools(server));
});

afterEach(() => {
  http?.restore();
  http = undefined;
});

function expectNoSecret(value: unknown): void {
  const text = JSON.stringify(value);
  for (const secret of SECRETS) expect(text).not.toContain(secret);
  expect(text).not.toContain("hooks.slack.com");
  expect(text).not.toContain("webhook.office.com");
}

describe("kubecostAlert", () => {
  it("maps a doc-shaped budget alert, counting its recipients", () => {
    expect(kubecostAlert(ALERT_CONFIGS.alerts[0])).toEqual({
      id: null,
      type: "budget",
      window: "1d",
      aggregation: "namespace",
      filter: "kubecost",
      threshold: 50,
      efficiencyThreshold: null,
      spendThreshold: null,
      baselineWindow: null,
      relativeThreshold: null,
      costMetric: null,
      emailCount: 1,
      slackWebhookSet: true,
      msTeamsWebhookSet: true,
    });
  });

  it("reads numeric strings and keeps an id", () => {
    expect(kubecostAlert(ALERT_CONFIGS.alerts[2])).toMatchObject({
      type: "efficiency",
      efficiencyThreshold: 0.4,
      spendThreshold: 100,
    });
    expect(kubecostAlert(ALERT_CONFIGS.alerts[1])).toMatchObject({
      id: "alert-2",
      relativeThreshold: 0.2,
      baselineWindow: "30d",
    });
  });

  it("scrubs a filter that names an address", () => {
    expect(kubecostAlert({ type: "budget", filter: `owner=${EMAIL}` })?.filter).toBe(
      "owner=<email>",
    );
  });

  it("is null without a type", () => {
    expect(kubecostAlert({ window: "1d" })).toBeNull();
  });
});

describe("kubecostAlertStatus", () => {
  it("reads the alert fields from a nested alert, or from the entry itself", () => {
    expect(kubecostAlertStatus(ALERT_STATUS[0])).toEqual({
      type: "budget",
      window: "1d",
      aggregation: "namespace",
      filter: "kubecost",
      scheduledOn: "2026-12-01T00:00:00Z",
      lastRun: "2026-12-21T00:00:00Z",
      nextRun: "2026-12-22T00:00:00Z",
      lastError: null,
    });
    expect(kubecostAlertStatus(ALERT_STATUS[1])).toMatchObject({
      type: "recurringUpdate",
      filter: "*",
    });
  });

  it("scrubs a lastError that quotes a webhook URL or an address", () => {
    expect(kubecostAlertStatus(ALERT_STATUS[1])?.lastError).toBe(
      'Post "<url>": dial tcp: i/o timeout',
    );
    expect(kubecostAlertStatus({ lastError: `550 no such user ${EMAIL}` })?.lastError).toBe(
      "550 no such user <email>",
    );
  });

  it("cuts a long lastError at 500 characters", () => {
    expect(kubecostAlertStatus({ lastError: "x".repeat(900) })?.lastError).toHaveLength(500);
  });
});

describe("kubecost_alert_list", () => {
  it("sends one GET to /model/alerts/configs and counts the global recipients", async () => {
    const stub = serve(JSON.stringify(ALERT_CONFIGS));
    const answer = (await configured(() => tools.callJson("kubecost_alert_list", {}))) as {
      alerts: { type: string }[];
    };
    expect(`${stub.only.method} ${stub.only.url}`).toBe(
      `GET ${KUBECOST_BASE}/model/alerts/configs`,
    );
    expect(answer).toMatchObject({
      globalEmailCount: 2,
      globalSlackWebhookSet: true,
      globalMsTeamsWebhookSet: false,
      skipped: 1,
    });
    expect(answer.alerts.map((a) => a.type)).toEqual(["budget", "spendChange", "efficiency"]);
    expectNoSecret(answer);
  });

  it("reads the config from a { code, data } wrapper too", async () => {
    serve(JSON.stringify({ code: 200, data: ALERT_CONFIGS }));
    const answer = (await configured(() => tools.callJson("kubecost_alert_list", {}))) as {
      alerts: unknown[];
    };
    expect(answer.alerts).toHaveLength(3);
  });

  it("is an error when HTTP 200 carries a failing code", async () => {
    serve(JSON.stringify({ code: 500, message: "alerts down" }));
    await expect(configured(() => tools.call("kubecost_alert_list", {}))).rejects.toThrow(
      "Kubecost 500: alerts down",
    );
  });
});

describe("kubecost_alert_status_list", () => {
  it("sends one GET to /model/alerts/status and maps each entry", async () => {
    const stub = serve(JSON.stringify(ALERT_STATUS));
    const answer = (await configured(() => tools.callJson("kubecost_alert_status_list", {}))) as {
      items: { type: string }[];
      skipped: number;
    };
    expect(`${stub.only.method} ${stub.only.url}`).toBe(`GET ${KUBECOST_BASE}/model/alerts/status`);
    expect(answer.items.map((s) => s.type)).toEqual(["budget", "recurringUpdate"]);
    expect(answer.skipped).toBe(0);
    expectNoSecret(answer);
  });

  it("reads a { code, data } wrapper and counts an entry that is not an object", async () => {
    serve(JSON.stringify({ code: 200, data: [...ALERT_STATUS, "junk"] }));
    const answer = (await configured(() => tools.callJson("kubecost_alert_status_list", {}))) as {
      items: unknown[];
      skipped: number;
    };
    expect(answer.items).toHaveLength(2);
    expect(answer.skipped).toBe(1);
  });

  it("is an error when the reply holds no list", async () => {
    serve(JSON.stringify({ code: 200, data: { a: 1 } }));
    await expect(configured(() => tools.call("kubecost_alert_status_list", {}))).rejects.toThrow(
      "Kubecost returned no alert status list",
    );
  });
});
