import { withEnv } from "../../../scripts/connector-tool-harness.ts";
/**
 * Kubecost budget and alert replies, written from Kubecost's Budget API and alerts pages (IBM,
 * Kubecost Self Hosted 2.x). Every recipient kind is present, so a leak test can look for each
 * secret string, not just a marker.
 */

export const KUBECOST_BASE = "http://kubecost.test:9090";

export const EMAIL = "ops@example.com";
export const SLACK_SECRET = "slacksecret";
export const TEAMS_SECRET = "teamssecret";
export const SIG_SECRET = "sigsecret";
export const SLACK_WEBHOOK = `https://hooks.slack.com/services/T000/B000/${SLACK_SECRET}`;
export const TEAMS_WEBHOOK = `https://example.webhook.office.com/webhookb2/aaa@bbb/IncomingWebhook/${TEAMS_SECRET}`;
export const TEAMS_SIG_WEBHOOK = `https://prod.logic.azure.com/workflows/x/triggers/manual/paths/invoke?api-version=1&sig=${SIG_SECRET}`;

/** The strings that must never reach a tool's output, a pre-state or an error. */
export const SECRETS = [EMAIL, SLACK_SECRET, TEAMS_SECRET, SIG_SECRET] as const;

export const ACTION = {
  percentage: 25,
  emails: [EMAIL, "finance@example.com"],
  slackWebhooks: [SLACK_WEBHOOK],
  msTeamsWebhooks: [TEAMS_WEBHOOK],
  lastFired: "2026-12-10T00:00:00Z",
};

export const BUDGET = {
  id: "bdg_1",
  name: "budget-rule",
  budgetType: "allocations",
  values: { namespace: ["kubecost"] },
  kind: "soft",
  interval: "monthly",
  intervalDay: 1,
  spendLimit: 400,
  actions: [ACTION],
  window: { start: "2026-12-01T00:00:00Z", end: "2027-01-01T00:00:00Z" },
  currentSpend: 120.5,
};

export const WEEKLY_BUDGET = {
  id: "bdg_2",
  name: "weekly-rule",
  type: "allocations",
  values: { cluster: ["test"] },
  kind: "soft",
  interval: "weekly",
  intervalDay: 3,
  spendLimit: 100,
  actions: [],
  window: { start: "2026-12-16T00:00:00Z", end: "2026-12-23T00:00:00Z" },
  currentSpend: 10,
};

export function budgets(...data: unknown[]): { code: number; data: unknown[] } {
  return { code: 200, data };
}

/** `/model/alerts/configs`: the shape of the ConfigMap's `alerts.json` in the alerts docs. */
export const ALERT_CONFIGS = {
  globalAlertEmails: [EMAIL, "recipient@example.com"],
  frontendUrl: "http://localhost:3000",
  globalSlackWebhookUrl: SLACK_WEBHOOK,
  globalMsTeamsWebhookUrl: "",
  alerts: [
    {
      type: "budget",
      threshold: 50,
      window: "1d",
      aggregation: "namespace",
      filter: "kubecost",
      ownerContact: [EMAIL],
      slackWebhookUrl: SLACK_WEBHOOK,
      msTeamsWebhookUrl: TEAMS_WEBHOOK,
    },
    {
      id: "alert-2",
      type: "spendChange",
      relativeThreshold: 0.2,
      window: "1d",
      baselineWindow: "30d",
      aggregation: "namespace",
      filter: "kubecost, default",
    },
    {
      type: "efficiency",
      window: "7d",
      aggregation: "cluster",
      efficiencyThreshold: 0.4,
      spendThreshold: "100",
    },
    { window: "1d" },
  ],
};

export const ALERT_STATUS = [
  {
    alert: { type: "budget", window: "1d", aggregation: "namespace", filter: "kubecost" },
    scheduledOn: "2026-12-01T00:00:00Z",
    lastRun: "2026-12-21T00:00:00Z",
    nextRun: "2026-12-22T00:00:00Z",
    lastError: "",
  },
  {
    type: "recurringUpdate",
    window: "7d",
    aggregation: "namespace",
    filter: "*",
    scheduledOn: "2026-12-01T00:00:00Z",
    lastRun: "2026-12-15T00:00:00Z",
    nextRun: "2026-12-22T00:00:00Z",
    lastError: `Post "${SLACK_WEBHOOK}": dial tcp: i/o timeout`,
  },
];

/** Run `fn` with the connector configured; `env` adds to or overrides what is set. */
export function configured<T>(fn: () => Promise<T>, env: Record<string, string | undefined> = {}) {
  return withEnv({ KUBECOST_URL: KUBECOST_BASE, KUBECOST_TOKEN: undefined, ...env }, fn);
}
