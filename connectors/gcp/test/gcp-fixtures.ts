/** Replies shaped as Google's docs show them, shared by the gcp cost tool tests. */
import { ACCT } from "./gcp-harness.ts";

export const BUDGET = `billingAccounts/${ACCT}/budgets/b-1`;

/** A Billing Budget API v1 budget (https://cloud.google.com/billing/docs/reference/budget/rest/v1/billingAccounts.budgets). */
export const DOC_BUDGET = {
  name: BUDGET,
  displayName: "Team budget",
  budgetFilter: {
    projects: ["projects/123456789012"],
    customPeriod: {
      startDate: { year: 2026, month: 1, day: 1 },
      endDate: { year: 2026, month: 12, day: 31 },
    },
  },
  amount: { specifiedAmount: { currencyCode: "USD", units: "1500", nanos: 250000000 } },
  thresholdRules: [{ thresholdPercent: 0.9, spendBasis: "CURRENT_SPEND" }],
  notificationsRule: { monitoringNotificationChannels: [] },
  etag: "etag-1",
};

export const MONTHLY_LAST_PERIOD = {
  name: `billingAccounts/${ACCT}/budgets/b-2`,
  displayName: "Follow last month",
  budgetFilter: { calendarPeriod: "MONTH" },
  amount: { lastPeriodAmount: {} },
  etag: "etag-2",
};

export const REC_NAME =
  "projects/my-project/locations/us-central1-a/recommenders/google.compute.instance.IdleResourceRecommender/recommendations/rec-1";

/** A Recommender v1 recommendation (https://cloud.google.com/recommender/docs/reference/rest/v1/projects.locations.recommenders.recommendations). */
export const DOC_REC = {
  name: REC_NAME,
  description: "Save cost by stopping Idle VM 'vm-1'.",
  recommenderSubtype: "STOP_VM",
  lastRefreshTime: "2026-12-01T06:00:00Z",
  primaryImpact: {
    category: "COST",
    costProjection: {
      cost: { currencyCode: "USD", units: "-42", nanos: -500000000 },
      duration: "2592000s",
    },
  },
  stateInfo: { state: "ACTIVE" },
  etag: '"rec-etag-1"',
  targetResources: [
    "//compute.googleapis.com/projects/my-project/zones/us-central1-a/instances/vm-1",
  ],
  content: {
    overview: {
      resourceName:
        "//compute.googleapis.com/projects/my-project/zones/us-central1-a/instances/vm-1",
    },
    operationGroups: [
      {
        operations: [
          {
            resource:
              "//compute.googleapis.com/projects/my-project/zones/us-central1-a/instances/vm-1",
          },
        ],
      },
    ],
  },
};
