import {
  type FetchStub,
  type RecordedRequest,
  withEnv,
} from "../../../scripts/connector-tool-harness.ts";
/**
 * Replies shaped as CloudZero API v2 documents them (the OpenAPI embedded in each
 * docs.cloudzero.com/reference page, read 2026-12-22). UNVERIFIED against a live account.
 */

export const API_KEY = "cz-test-key-0123456789";
export const BASE = "https://api.cloudzero.com";

/** Recipients a view holds: none of these may ever appear in an answer. */
export const EMAIL_A = "alice.recipient@example.com";
export const EMAIL_B = "bob.recipient@example.com";
export const SLACK_NAME = "finops-alerts-channel";
export const SLACK_ID = "C0SLACKSECRET";
export const CREATED_BY = "user-createdby-4711";
export const OWNER = "user-owner-4712";
export const SECRETS = [EMAIL_A, EMAIL_B, SLACK_NAME, SLACK_ID, CREATED_BY, OWNER] as const;

export function pagination(nextCursor: string | null = null) {
  return {
    page_count: 1,
    item_count: 1,
    total_count: 1,
    cursor: {
      next_cursor: nextCursor,
      previous_cursor: null,
      has_next: nextCursor !== null,
      has_previous: false,
    },
  };
}

export const VIEW = {
  id: "v_1",
  name: "Production",
  filter: { accounts: ["123456789012"] },
  principal_dimension: "Service",
  connections: {
    email: { addresses: [EMAIL_A, EMAIL_B], include_all_organizers: true },
    slack: [{ id: SLACK_ID, name: SLACK_NAME }],
  },
  notifications: { weekly: true, monthly: false },
  visibility: "shared",
  created_by: CREATED_BY,
  owner: OWNER,
  last_updated: "1766400000",
  anomalies: {
    enabled: true,
    threshold_type: "Automatic",
    threshold_amount: 10,
    min_cost_impact: 1,
  },
};

export function views(...items: unknown[]) {
  return { pagination: pagination(), sorting: {}, filtering: {}, views: items };
}

export const DIMENSIONS = {
  dimensions: [
    { id: "Service", name: "Service" },
    { id: "Tag:Name", name: "Name" },
  ],
};

/** A budget as `GET /v2/budgets?expand=current` returns it. */
export const BUDGET = {
  id: "b_1",
  name: "Prod monthly",
  view: { id: "v_1" },
  planned_limits: {
    monthly: {
      "2026-12-01T00:00:00+00:00": { amount: "1000.00" },
      "2026-11-01T00:00:00Z": { amount: "900" },
      "2027-01-01T00:00:00+00:00": { amount: "1100.50" },
    },
  },
  alerts: { "100": "Y", "80": "N" },
  cost_type: "real_cost",
  granularity: "monthly",
  created: "1764547200",
  last_updated: "1766400000",
  current: { actual: "412.25", planned: "1000.00" },
};

export function budgets(...items: unknown[]) {
  return { pagination: pagination(), sorting: {}, filtering: {}, budgets: items };
}

export const INSIGHT = {
  id: "i_1",
  title: "Idle RDS instance",
  status: "new",
  effort: "low",
  category: "Cost Anomaly",
  cost_impact: "120.50",
  description: "An RDS instance has had no connections for 14 days.",
  link: "https://app.cloudzero.com/insights/i_1",
  created: "1766000000",
  last_updated: "1766400000",
};

export function insights(...items: unknown[]) {
  return { pagination: pagination(), sorting: {}, filtering: {}, insights: items };
}

export const METADATA_SECRET = "metadata-internal-arn-999";
export const REASON_SECRET = "changed-by-someone-private";

export const RECOMMENDATION = {
  recommendation_id: "rec-12345",
  title: "Rightsize EC2 instance",
  category: "optimization",
  optimization_id: "CIR-AWS-00216",
  recommendation_type_id: "CIR-AWS-00216",
  source: "CloudZero",
  effort: "low",
  status: "not_started",
  work_item: null,
  cost_impact_last_30_days: 150,
  realized_savings_last_30_days: 0,
  resource: "arn:aws:ec2:us-east-1:123456789012:instance/i-0abc",
  resource_type: "instance",
  resource_name: "web-1",
  account: ["123456789012"],
  cloud_provider: ["AWS"],
  region: ["us-east-1"],
  service: ["AmazonEC2"],
  created: 1766000000,
  metadata: { arn: METADATA_SECRET },
  last_updated_reason: REASON_SECRET,
  suggested_actions: "resize",
  cost_graph_filters: { a: 1 },
};

export function recommendations(...items: unknown[]) {
  return { recommendations: items, pagination: pagination() };
}

/** Run `fn` with the connector configured; `env` adds to or overrides what is set. */
export function configured<T>(fn: () => Promise<T>, env: Record<string, string | undefined> = {}) {
  return withEnv({ CLOUDZERO_API_KEY: API_KEY, CLOUDZERO_TEST_KEY: undefined, ...env }, fn);
}

/** The request that changed something, if the stub saw one. */
export function writeOf(stub: FetchStub): RecordedRequest | undefined {
  return stub.calls.find((c) => c.method !== "GET");
}
