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
