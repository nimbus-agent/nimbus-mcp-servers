import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { type FetchStub, stubFetch } from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { datadogRecommendation } from "../src/recommendation.ts";
import { bodyOf, configured, paramsOf, toolsAt } from "./fixtures.ts";

const KEY = "arn:aws:ec2:us-east-1:123456789012:instance/i-1234567890abcdef0";
const RAW = {
  id: "encoded-event-id-1",
  type: "recommendation",
  attributes: {
    cloud_provider: "aws",
    custom: { code_location: { file_path: "terraform/ec2.tf" } },
    daily_cost: { amount: 2.5, currency: "USD" },
    dd_resource_key: KEY,
    effort: "low",
    potential_daily_savings: { amount: 1.23, currency: "USD" },
    recommendation_type: "terminate",
    recommender_id: "aws_ec2_instance_unused",
    resource_id: "i-1234567890abcdef0",
    resource_type: "EC2 Instance",
    risk: "low",
    status: "In Progress",
    tags: ["env:prod"],
    timestamp: "2026-11-11T12:00:00Z",
  },
};

let http: FetchStub | undefined;

async function list(args: Record<string, unknown>, token?: string): Promise<unknown> {
  http?.restore();
  http = stubFetch(
    JSON.stringify({
      data: [RAW, { type: "recommendation" }],
      meta: { page: { page_size: 2, ...(token === undefined ? {} : { next_page_token: token }) } },
    }),
  );
  return configured(() => toolsAt().callJson("datadog_cost_recommendation_list", args));
}

beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
});

afterEach(() => {
  resetConnectorModeForTests();
  http?.restore();
  http = undefined;
});

describe("datadogRecommendation", () => {
  it("maps the documented example, with the saving left per day", () => {
    expect(datadogRecommendation(RAW)).toEqual({
      id: "encoded-event-id-1",
      provider: "aws",
      accountId: null,
      service: "EC2 Instance",
      resource: "i-1234567890abcdef0",
      description: "aws_ec2_instance_unused",
      type: "terminate",
      category: null,
      saving: { amount: 1.23, period: "day", currency: "USD" },
      resourcesAffected: null,
      createdAt: null,
      documentationUrl: null,
      status: "In Progress",
      resourceKey: KEY,
      effort: "low",
      risk: "low",
      dailyCost: 2.5,
      generatedAt: "2026-11-11T12:00:00Z",
    });
  });

  it("reads a saving that is not a number as null", () => {
    const raw = { id: "r", attributes: { potential_daily_savings: { amount: "much" } } };
    expect(datadogRecommendation(raw)?.saving).toEqual({
      amount: null,
      period: "day",
      currency: null,
    });
  });
});

describe("datadog_cost_recommendation_list", () => {
  it("asks for the active ones, largest saving first", async () => {
    const answer = await list({});
    expect(answer).toMatchObject({
      items: [{ id: "encoded-event-id-1" }],
      nextCursor: null,
      skipped: 1,
    });
    expect(http?.only.method).toBe("POST");
    expect([...paramsOf(http?.only)]).toEqual([["page[size]", "50"]]);
    expect(bodyOf(http?.only)).toEqual({
      data: {
        type: "recommendations_filter",
        attributes: {
          view: "active",
          sort: [{ expression: "@potential_daily_savings", order: "DESC" }],
        },
      },
    });
  });

  it("sends the view, the filter and the page, and hands on the next cursor", async () => {
    const answer = await list(
      { view: "open", filter: "@resource_type:x", limit: 5, cursor: "tok==" },
      "next==",
    );
    expect(answer).toMatchObject({ nextCursor: "next==" });
    expect(paramsOf(http?.only).get("page[token]")).toBe("tok==");
    expect(paramsOf(http?.only).get("page[size]")).toBe("5");
    expect(bodyOf(http?.only)).toMatchObject({
      data: { attributes: { view: "open", filter: "@resource_type:x" } },
    });
  });

  it("refuses a next page it could not take back", async () => {
    await expect(list({}, "bad token")).rejects.toThrow(
      "Datadog returned a next page this connector cannot page to",
    );
  });
});
