import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  type FetchStub,
  type RecordedRequest,
  type StubReply,
  stubFetch,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { BASE, configured, paramsOf, toolsAt, trace } from "./fixtures.ts";

let http: FetchStub | undefined;

function serve(reply: StubReply | ((req: RecordedRequest) => StubReply | undefined)): FetchStub {
  http?.restore();
  http = stubFetch(reply);
  return http;
}

const METRICS = JSON.stringify({
  data: [
    { id: "aws.cost.net.amortized", type: "cost_metric" },
    { id: "gcp.cost.amortized", type: "cost_metric" },
  ],
});
const CURRENCY = JSON.stringify({ data: [{ id: "USD", type: "cost_currency" }] });

const metadata =
  (currency: string = CURRENCY) =>
  (req: RecordedRequest): StubReply =>
    req.url.includes("/currency") ? currency : METRICS;

beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
});

afterEach(() => {
  resetConnectorModeForTests();
  http?.restore();
  http = undefined;
});

describe("the tools that were here before", () => {
  it("lists monitors with both key headers", async () => {
    const stub = serve("[]");
    await configured(() => toolsAt().callJson("datadog_monitor_list", {}));
    expect(stub.only.url).toBe(`${BASE}/api/v1/monitor`);
    expect(stub.only.headers["dd-api-key"]).toBe("dd-api-key");
    expect(stub.only.headers["dd-application-key"]).toBe("dd-app-key");
  });

  it("lists incidents with a page size of 10 by default", async () => {
    const stub = serve("{}");
    await configured(() => toolsAt().callJson("datadog_incident_list", {}));
    expect(stub.only.url).toBe(`${BASE}/api/v2/incidents?page[size]=10`);
  });

  it("refuses one key alone, naming the pair", async () => {
    const stub = serve("[]");
    await expect(
      configured(() => toolsAt().callJson("datadog_monitor_list", {}), { DD_APP_KEY: undefined }),
    ).rejects.toThrow("DD_API_KEY and DD_APP_KEY must be set");
    expect(stub.calls).toHaveLength(0);
  });
});

describe("datadog_cost_metric_list", () => {
  it("asks for this UTC month's metrics and currency by default", async () => {
    const stub = serve(metadata());
    const answer = await configured(() => toolsAt().callJson("datadog_cost_metric_list", {}));
    expect(answer).toEqual({
      month: "2026-12",
      items: [{ metric: "aws.cost.net.amortized" }, { metric: "gcp.cost.amortized" }],
      dominantCurrency: "USD",
    });
    expect(trace(stub).sort()).toEqual([
      "GET /api/v2/cost/tag_metadata/currency",
      "GET /api/v2/cost/tag_metadata/metrics",
    ]);
    for (const call of stub.calls) {
      expect(paramsOf(call).get("filter[month]")).toBe("2026-12");
      expect(paramsOf(call).has("filter[provider]")).toBe(false);
    }
  });

  it("sends a given month and provider", async () => {
    const stub = serve(metadata());
    await configured(() =>
      toolsAt().callJson("datadog_cost_metric_list", { month: "2026-02", provider: "aws" }),
    );
    for (const call of stub.calls) {
      expect(paramsOf(call).get("filter[month]")).toBe("2026-02");
      expect(paramsOf(call).get("filter[provider]")).toBe("aws");
    }
  });

  it("reports no currency as null, never a guess", async () => {
    serve(metadata(JSON.stringify({ data: [] })));
    const answer = await configured(() => toolsAt().callJson("datadog_cost_metric_list", {}));
    expect(answer).toMatchObject({ dominantCurrency: null });
  });

  it("goes to the site DD_SITE names", async () => {
    const stub = serve(metadata());
    await configured(() => toolsAt().callJson("datadog_cost_metric_list", {}), {
      DD_SITE: "datadoghq.eu",
    });
    for (const call of stub.calls) {
      expect(new URL(call.url).origin).toBe("https://api.datadoghq.eu");
    }
  });
});

describe("datadog_cost_tag_key_list", () => {
  it("lists keys, with and without details", async () => {
    const stub = serve(
      JSON.stringify({
        data: [
          {
            id: "providername",
            type: "cost_tag_key",
            attributes: {
              value: "providername",
              sources: ["focus"],
              details: { description: "The cloud provider.", tag_values: ["aws", "gcp"] },
            },
          },
          { id: "service", type: "cost_tag_key", attributes: { value: "service", sources: [] } },
        ],
      }),
    );
    const answer = await configured(() =>
      toolsAt().callJson("datadog_cost_tag_key_list", { metric: "aws.cost.amortized" }),
    );
    expect(answer).toEqual({
      items: [
        {
          key: "providername",
          sources: ["focus"],
          description: "The cloud provider.",
          exampleValues: ["aws", "gcp"],
        },
        { key: "service", sources: [], description: null, exampleValues: [] },
      ],
    });
    expect(paramsOf(stub.only).get("filter[metric]")).toBe("aws.cost.amortized");
  });

  it("refuses a 200 without data, naming the endpoint and quoting nothing", async () => {
    serve(JSON.stringify({ secret: "do-not-quote" }));
    const run = configured(() => toolsAt().callJson("datadog_cost_tag_key_list", {}));
    await expect(run).rejects.toThrow("Datadog's reply to /api/v2/cost/tag_keys has no data list");
    await expect(run).rejects.not.toThrow("do-not-quote");
  });
});
