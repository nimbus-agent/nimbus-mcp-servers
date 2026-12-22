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
import { vantageAnomalyAlert } from "../src/anomaly-alert.ts";
import { registerVantageToolsWith } from "../src/tools.ts";
import { ANOMALY_ALERT, ANOMALY_ALERTS_PAGE_ONE, TEST_TOKEN } from "./fixtures.ts";

// The budget writes register through the consent kit, which builds them only once the mode is
// set: gateway mode, as the gateway spawns the connector.
beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
});

afterEach(() => {
  resetConnectorModeForTests();
});

const LIST = "https://api.vantage.sh/v2/anomaly_alerts";

let tools: CapturedTools;
let http: FetchStub | undefined;

function serve(reply: StubReply): FetchStub {
  http?.restore();
  http = stubFetch(reply);
  return http;
}

function configured(fn: () => Promise<void>): Promise<void> {
  return withEnv({ VANTAGE_API_TOKEN: TEST_TOKEN }, fn);
}

beforeEach(() => {
  tools = captureTools((server: never) =>
    registerVantageToolsWith(server, { now: () => 0, sleep: async () => undefined }),
  );
});

afterEach(() => {
  http?.restore();
  http = undefined;
});

describe("vantageAnomalyAlert", () => {
  it("maps a spec-shaped alert to every field", () => {
    expect(vantageAnomalyAlert(ANOMALY_ALERT)).toEqual({
      token: "anmly_alrt_example",
      createdAt: "2026-12-10T08:00:00Z",
      alertedAt: "2026-12-10T09:00:00Z",
      category: "Compute",
      provider: "aws",
      service: "Amazon EC2",
      amount: 512.4,
      previousAmount: 120,
      sevenDayAverage: 131.75,
      status: "active",
      feedback: null,
      resources: ["i-0abc", "i-0def"],
      costReportToken: "rprt_example",
    });
  });

  it("reads an amount string that does not spell a number as null, and keeps the alert", () => {
    for (const bad of ["12,50", "abc", ""]) {
      const alert = vantageAnomalyAlert({ ...ANOMALY_ALERT, amount: bad, previous_amount: bad });
      expect(alert?.amount).toBeNull();
      expect(alert?.previousAmount).toBeNull();
      expect(alert?.token).toBe("anmly_alrt_example");
    }
    expect(vantageAnomalyAlert({ ...ANOMALY_ALERT, amount: "-0.50" })?.amount).toBe(-0.5);
  });

  it("keeps only string resources, and is null without a token", () => {
    expect(vantageAnomalyAlert({ ...ANOMALY_ALERT, resources: ["a", 1, null] })?.resources).toEqual(
      ["a"],
    );
    expect(vantageAnomalyAlert({ ...ANOMALY_ALERT, token: "" })).toBeNull();
    expect(vantageAnomalyAlert(null)).toBeNull();
  });
});

describe("vantage_anomaly_alert_list", () => {
  it("asks for 1000 alerts on page 1 with no date or filter by default, counting one without a token", async () => {
    const stub = serve(JSON.stringify(ANOMALY_ALERTS_PAGE_ONE));
    let answer: unknown;
    await configured(async () => {
      answer = await tools.callJson("vantage_anomaly_alert_list", {});
    });
    expect(stub.only.method).toBe("GET");
    expect(stub.only.url).toBe(`${LIST}?limit=1000&page=1`);
    const page = answer as { items: { token: string }[]; nextCursor: string; skipped: number };
    expect(page.items.map((a) => a.token)).toEqual(["anmly_alrt_example"]);
    expect(page.nextCursor).toBe("2");
    expect(page.skipped).toBe(1);
  });

  it("sends each filter given, URL-encoded, and the dates as UTC timestamps", async () => {
    const stub = serve('{"anomaly_alerts":[]}');
    await configured(async () => {
      await tools.call("vantage_anomaly_alert_list", {
        cursor: "3",
        limit: 10,
        sinceMs: Date.UTC(2026, 11, 1),
        untilMs: Date.UTC(2026, 11, 15, 6),
        provider: "aws",
        service: "Amazon EC2&x=1",
        costReportToken: "rprt_example",
      });
    });
    const url = new URL(stub.only.url);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      limit: "10",
      page: "3",
      start_date: "2026-12-01T00:00:00.000Z",
      end_date: "2026-12-15T06:00:00.000Z",
      provider: "aws",
      service: "Amazon EC2&x=1",
      cost_report_token: "rprt_example",
    });
  });

  it("sends only the date that is given", async () => {
    const stub = serve('{"anomaly_alerts":[]}');
    await configured(async () => {
      await tools.call("vantage_anomaly_alert_list", { untilMs: Date.UTC(2026, 11, 15) });
    });
    expect(stub.only.url).toBe(`${LIST}?limit=1000&page=1&end_date=2026-12-15T00%3A00%3A00.000Z`);
  });

  it("refuses a since after the until, and a cost report token outside the alphabet, before any request", async () => {
    const stub = serve('{"anomaly_alerts":[]}');
    await configured(async () => {
      await expect(
        tools.call("vantage_anomaly_alert_list", { sinceMs: 2000, untilMs: 1000 }),
      ).rejects.toThrow("sinceMs");
      await expect(
        tools.call("vantage_anomaly_alert_list", { costReportToken: "a/b" }),
      ).rejects.toThrow("a Vantage token");
    });
    expect(stub.calls).toHaveLength(0);
  });
});

describe("vantage_anomaly_alert_get", () => {
  it("fetches one alert by its encoded token and maps it", async () => {
    const stub = serve(JSON.stringify(ANOMALY_ALERT));
    let answer: unknown;
    await configured(async () => {
      answer = await tools.callJson("vantage_anomaly_alert_get", {
        alertToken: "anmly_alrt_example",
      });
    });
    expect(stub.only.url).toBe(`${LIST}/anmly_alrt_example`);
    expect((answer as { amount: number }).amount).toBe(512.4);
  });

  it("names the missing alert on a 404, and throws on an unreadable reply", async () => {
    serve({ status: 404, body: '{"errors":["Not Found"]}' });
    await configured(async () => {
      await expect(
        tools.call("vantage_anomaly_alert_get", { alertToken: "anmly_gone" }),
      ).rejects.toThrow("no Vantage anomaly alert anmly_gone");
    });
    serve("{}");
    await configured(async () => {
      await expect(
        tools.call("vantage_anomaly_alert_get", { alertToken: "anmly_x" }),
      ).rejects.toThrow("Vantage returned no readable anomaly alert anmly_x");
    });
  });
});
