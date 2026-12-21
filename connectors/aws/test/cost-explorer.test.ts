// Documentation-shaped Cost Explorer replies (the GetCostAndUsage example and its field reference,
// https://docs.aws.amazon.com/aws-cost-management/latest/APIReference/API_GetCostAndUsage.html),
// never a live recording.
import { describe, expect, it } from "bun:test";
import {
  ceAnomaly,
  ceCostRows,
  ceGroupName,
  ceMonitor,
  ceSubscription,
  cliPage,
  monitorDocument,
  subscriberProblem,
  subscribersDocument,
  subscriptionDocument,
  thresholdExpression,
} from "../src/cost-explorer.ts";

const SERVICE_AND_TEAM = [
  { type: "DIMENSION", key: "SERVICE" },
  { type: "TAG", key: "team" },
] as const;

function period(start: string, groups: unknown[], extra: Record<string, unknown> = {}) {
  return {
    TimePeriod: { Start: start, End: "2026-12-02" },
    Total: {},
    Groups: groups,
    Estimated: false,
    ...extra,
  };
}

function group(keys: string[], amount: unknown, unit: unknown = "USD") {
  return { Keys: keys, Metrics: { UnblendedCost: { Amount: amount, Unit: unit } } };
}

describe("ceGroupName", () => {
  it("names a dimension by its key, a tag as tag:<key>, a cost category as cost_category:<key>", () => {
    expect(ceGroupName({ type: "DIMENSION", key: "SERVICE" })).toBe("SERVICE");
    expect(ceGroupName({ type: "TAG", key: "team" })).toBe("tag:team");
    expect(ceGroupName({ type: "COST_CATEGORY", key: "Env" })).toBe("cost_category:Env");
  });
});

describe("ceCostRows", () => {
  it("makes one row per period and group, in the grouping order", () => {
    const page = ceCostRows(
      {
        ResultsByTime: [period("2026-12-01", [group(["Amazon EC2", "team$web"], "12.5")])],
        NextPageToken: "tok",
      },
      "UnblendedCost",
      SERVICE_AND_TEAM,
    );
    expect(page).toEqual({
      items: [
        {
          date: "2026-12-01",
          amount: 12.5,
          currency: "USD",
          groups: [
            { name: "SERVICE", value: "Amazon EC2" },
            { name: "tag:team", value: "web" },
          ],
          attributes: { end: "2026-12-02", estimated: "false" },
        },
      ],
      nextCursor: "tok",
      skipped: 0,
    });
  });

  it("reads the period total when there is no group-by", () => {
    const page = ceCostRows(
      {
        ResultsByTime: [
          {
            TimePeriod: { Start: "2026-12-01", End: "2026-12-02" },
            Total: { UnblendedCost: { Amount: "3", Unit: "USD" } },
            Groups: [],
            Estimated: true,
          },
        ],
      },
      "UnblendedCost",
      [],
    );
    expect(page.items).toEqual([
      {
        date: "2026-12-01",
        amount: 3,
        currency: "USD",
        groups: [],
        attributes: { end: "2026-12-02", estimated: "true" },
      },
    ]);
    expect(page.nextCursor).toBeNull();
  });

  it.each([
    ["an empty amount", ""],
    ["NaN", "NaN"],
    ["a missing amount", undefined],
  ])("skips and counts a row with %s, never 0", (_name, amount) => {
    const page = ceCostRows(
      { ResultsByTime: [period("2026-12-01", [group(["EC2", "team$a"], amount)])] },
      "UnblendedCost",
      SERVICE_AND_TEAM,
    );
    expect(page.items).toEqual([]);
    expect(page.skipped).toBe(1);
  });

  it("an empty tag value is untagged; a value holding $ keeps all after the first $", () => {
    const page = ceCostRows(
      {
        ResultsByTime: [
          period("2026-12-01", [group(["EC2", "team$"], "1"), group(["EC2", "team$a$b"], "2")]),
        ],
      },
      "UnblendedCost",
      SERVICE_AND_TEAM,
    );
    expect(page.items.map((r) => r.groups[1])).toEqual([
      { name: "tag:team", value: null },
      { name: "tag:team", value: "a$b" },
    ]);
  });

  it("a usage metric's unit is never a currency: kept in attributes.unit", () => {
    const usage = (unit: string) => ({
      Keys: ["EC2", "team$a"],
      Metrics: { UsageQuantity: { Amount: "7", Unit: unit } },
    });
    const page = ceCostRows(
      { ResultsByTime: [period("2026-12-01", [usage("N/A"), usage("Hrs")])] },
      "UsageQuantity",
      SERVICE_AND_TEAM,
    );
    expect(page.items.map((r) => [r.currency, r.attributes?.["unit"]])).toEqual([
      [null, "N/A"],
      [null, "Hrs"],
    ]);
  });

  it("skips and counts a period whose start does not parse, and a group without keys", () => {
    const page = ceCostRows(
      {
        ResultsByTime: [
          period("not a date", [group(["EC2", "team$a"], "1")]),
          period("2026-12-01", [{ Metrics: { UnblendedCost: { Amount: "1", Unit: "USD" } } }]),
        ],
      },
      "UnblendedCost",
      SERVICE_AND_TEAM,
    );
    expect(page.items).toEqual([]);
    expect(page.skipped).toBe(2);
  });

  it("a reply without ResultsByTime is refused, not read as no spend", () => {
    expect(() => ceCostRows({}, "UnblendedCost", [])).toThrow(
      "unexpected reply from aws ce get-cost-and-usage",
    );
  });
});

// The documented Anomaly, AnomalyMonitor and AnomalySubscription objects
// (API_Anomaly.html, API_AnomalyMonitor.html, API_AnomalySubscription.html).
const ANOMALY = {
  AnomalyId: "anom-1",
  AnomalyStartDate: "2026-12-01",
  AnomalyEndDate: "2026-12-02",
  DimensionValue: "Amazon EC2",
  MonitorArn: "arn:aws:ce::123456789012:anomalymonitor/m-1",
  Feedback: "YES",
  AnomalyScore: { MaxScore: 0.9, CurrentScore: 0.4 },
  Impact: {
    MaxImpact: 120,
    TotalImpact: 300,
    TotalActualSpend: 500,
    TotalExpectedSpend: 200,
    TotalImpactPercentage: 150,
  },
  RootCauses: [
    {
      Service: "Amazon EC2",
      Region: "us-east-1",
      LinkedAccount: "123456789012",
      LinkedAccountName: "prod",
      UsageType: "BoxUsage:m5.large",
      Impact: { Contribution: 280 },
    },
  ],
};

describe("ceAnomaly", () => {
  it("reads the documented anomaly", () => {
    expect(ceAnomaly(ANOMALY)).toEqual({
      id: "anom-1",
      startDate: "2026-12-01",
      endDate: "2026-12-02",
      monitorArn: "arn:aws:ce::123456789012:anomalymonitor/m-1",
      dimensionValue: "Amazon EC2",
      feedback: "YES",
      score: { max: 0.9, current: 0.4 },
      impact: { total: 300, actual: 500, expected: 200, percentage: 150, max: 120 },
      rootCauses: [
        {
          service: "Amazon EC2",
          region: "us-east-1",
          linkedAccount: "123456789012",
          usageType: "BoxUsage:m5.large",
          contribution: 280,
        },
      ],
    });
  });

  it("an anomaly without an id is not read; an impact that is not a number is null", () => {
    expect(ceAnomaly({ ...ANOMALY, AnomalyId: undefined })).toBeNull();
    expect(ceAnomaly({ ...ANOMALY, Impact: { TotalImpact: "300" } })?.impact).toEqual({
      total: null,
      actual: null,
      expected: null,
      percentage: null,
      max: null,
    });
  });
});

describe("ceMonitor and ceSubscription", () => {
  it("reads the documented monitor", () => {
    expect(
      ceMonitor({
        MonitorArn: "arn:aws:ce::123456789012:anomalymonitor/m-1",
        MonitorName: "services",
        MonitorType: "DIMENSIONAL",
        MonitorDimension: "SERVICE",
        CreationDate: "2026-11-01",
        LastEvaluatedDate: "2026-12-01",
        DimensionalValueCount: 40,
      }),
    ).toEqual({
      arn: "arn:aws:ce::123456789012:anomalymonitor/m-1",
      name: "services",
      type: "DIMENSIONAL",
      dimension: "SERVICE",
      specification: null,
      createdAt: "2026-11-01",
      lastEvaluatedAt: "2026-12-01",
    });
    expect(ceMonitor({ MonitorName: "no arn" })).toBeNull();
  });

  it("reads the documented subscription", () => {
    expect(
      ceSubscription({
        SubscriptionArn: "arn:aws:ce::123456789012:anomalysubscription/s-1",
        AccountId: "123456789012",
        SubscriptionName: "daily",
        MonitorArnList: ["arn:aws:ce::123456789012:anomalymonitor/m-1"],
        Subscribers: [{ Address: "ops@example.com", Type: "EMAIL", Status: "CONFIRMED" }],
        Frequency: "DAILY",
        ThresholdExpression: {
          Dimensions: {
            Key: "ANOMALY_TOTAL_IMPACT_ABSOLUTE",
            MatchOptions: ["GREATER_THAN_OR_EQUAL"],
            Values: ["100"],
          },
        },
      }),
    ).toEqual({
      arn: "arn:aws:ce::123456789012:anomalysubscription/s-1",
      name: "daily",
      frequency: "DAILY",
      monitorArns: ["arn:aws:ce::123456789012:anomalymonitor/m-1"],
      subscribers: [{ address: "ops@example.com", type: "EMAIL", status: "CONFIRMED" }],
      thresholdExpression: {
        Dimensions: {
          Key: "ANOMALY_TOTAL_IMPACT_ABSOLUTE",
          MatchOptions: ["GREATER_THAN_OR_EQUAL"],
          Values: ["100"],
        },
      },
    });
    expect(ceSubscription({ SubscriptionName: "no arn" })).toBeNull();
  });
});

describe("cliPage", () => {
  it("reads a list and the page token its command names, counting records that do not read", () => {
    expect(
      cliPage(
        { Anomalies: [ANOMALY, { AnomalyId: 7 }], NextPageToken: "t2", NextToken: "wrong" },
        "Anomalies",
        ceAnomaly,
        "get-anomalies",
        "NextPageToken",
      ),
    ).toMatchObject({ items: [{ id: "anom-1" }], nextCursor: "t2", skipped: 1 });
    expect(() => cliPage({}, "Anomalies", ceAnomaly, "ce get-anomalies", "NextPageToken")).toThrow(
      "unexpected reply from aws ce get-anomalies",
    );
  });
});

describe("the anomaly documents", () => {
  it("monitorDocument: an AWS-managed monitor by service, by tag key, or a custom one by accounts", () => {
    expect(monitorDocument({ name: "svc", dimension: "SERVICE" })).toEqual({
      MonitorName: "svc",
      MonitorType: "DIMENSIONAL",
      MonitorDimension: "SERVICE",
    });
    expect(monitorDocument({ name: "by-team", dimension: "TAG", key: "team" })).toEqual({
      MonitorName: "by-team",
      MonitorType: "DIMENSIONAL",
      MonitorDimension: "TAG",
      MonitorSpecification: { Tags: { Key: "team" } },
    });
    expect(monitorDocument({ name: "cc", dimension: "COST_CATEGORY", key: "Env" })).toMatchObject({
      MonitorSpecification: { CostCategories: { Key: "Env" } },
    });
    expect(
      monitorDocument({ name: "two", linkedAccounts: ["123456789012", "210987654321"] }),
    ).toEqual({
      MonitorName: "two",
      MonitorType: "CUSTOM",
      MonitorSpecification: {
        Dimensions: { Key: "LINKED_ACCOUNT", Values: ["123456789012", "210987654321"] },
      },
    });
  });

  it.each([
    [
      "neither a dimension nor accounts",
      { name: "x" },
      "exactly one of dimension or linkedAccounts",
    ],
    [
      "both",
      { name: "x", dimension: "SERVICE", linkedAccounts: ["123456789012"] },
      "exactly one of dimension or linkedAccounts",
    ],
    ["a tag monitor without a key", { name: "x", dimension: "TAG" }, "needs a key"],
    [
      "a service monitor with a key",
      { name: "x", dimension: "SERVICE", key: "team" },
      "takes no key",
    ],
  ] as const)("monitorDocument refuses %s", (_name, input, message) => {
    expect(() => monitorDocument(input)).toThrow(message);
  });

  it("thresholdExpression: one bound alone, both under And, values as strings", () => {
    const abs = {
      Dimensions: {
        Key: "ANOMALY_TOTAL_IMPACT_ABSOLUTE",
        MatchOptions: ["GREATER_THAN_OR_EQUAL"],
        Values: ["100"],
      },
    };
    const pct = {
      Dimensions: {
        Key: "ANOMALY_TOTAL_IMPACT_PERCENTAGE",
        MatchOptions: ["GREATER_THAN_OR_EQUAL"],
        Values: ["12.5"],
      },
    };
    expect(thresholdExpression({ absolute: 100 })).toEqual(abs);
    expect(thresholdExpression({ absolute: 100, percent: 12.5 })).toEqual({ And: [abs, pct] });
    expect(() => thresholdExpression({})).toThrow("thresholdAbsolute or thresholdPercent");
  });

  it("subscriberProblem: IMMEDIATE goes to an SNS topic, DAILY and WEEKLY to email", () => {
    const sns = "arn:aws:sns:us-east-1:123456789012:alerts";
    expect(subscriberProblem("IMMEDIATE", undefined, sns)).toBeUndefined();
    expect(subscriberProblem("DAILY", ["a@example.com"], undefined)).toBeUndefined();
    expect(subscriberProblem("IMMEDIATE", ["a@example.com"], undefined)).toContain("snsTopicArn");
    expect(subscriberProblem("WEEKLY", undefined, sns)).toContain("emails");
    expect(subscriberProblem("DAILY", ["a@example.com"], sns)).toContain("not both");
  });

  it("subscriptionDocument and subscribersDocument", () => {
    expect(subscribersDocument(["a@example.com"], undefined)).toEqual([
      { Address: "a@example.com", Type: "EMAIL" },
    ]);
    expect(
      subscriptionDocument({
        name: "daily",
        monitorArns: ["arn:aws:ce::123456789012:anomalymonitor/m-1"],
        frequency: "DAILY",
        emails: ["a@example.com"],
        thresholdAbsolute: 50,
      }),
    ).toEqual({
      SubscriptionName: "daily",
      MonitorArnList: ["arn:aws:ce::123456789012:anomalymonitor/m-1"],
      Subscribers: [{ Address: "a@example.com", Type: "EMAIL" }],
      Frequency: "DAILY",
      ThresholdExpression: {
        Dimensions: {
          Key: "ANOMALY_TOTAL_IMPACT_ABSOLUTE",
          MatchOptions: ["GREATER_THAN_OR_EQUAL"],
          Values: ["50"],
        },
      },
    });
  });
});
