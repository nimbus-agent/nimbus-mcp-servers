import { withEnv } from "../../../scripts/connector-tool-harness.ts";
/**
 * Fixtures for the GitGuardian tests: an incident and an occurrence carrying every field of the
 * API's schemas plus planted values. Every `PLANT-` string is something that must never leave the
 * connector, so a test fails if one reaches a tool's output.
 */

export function plantedIncident(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 4242,
    date: "2026-12-01T10:00:00Z",
    detector: {
      name: "slack_bot_token",
      display_name: "Slack Bot Token",
      nature: "specific",
      family: "api",
      category: "messaging",
      detector_group_name: "slackbot_token",
      detector_group_display_name: "Slack Bot Token",
      revocation_mode: "manual",
      revocation_credentials: { token: "PLANT-9" },
      revocation_optional_credentials: { token: "PLANT-9B" },
    },
    secret_id: "PLANT-ID-3",
    secret_hash: "PLANT-HASH-1",
    hmsl_hash: "PLANT-HMSL-2",
    gitguardian_url: "https://dashboard.gitguardian.com/workspace/1/incidents/4242",
    regression: false,
    status: "TRIGGERED",
    assignee_id: 7,
    assignee_email: "eric@example.com",
    occurrences_count: 3,
    secret_presence: "PLANT-PRESENCE",
    ignore_reason: null,
    triggered_at: "2026-12-01T10:00:00Z",
    ignored_at: null,
    ignorer_id: null,
    ignorer_api_token_id: null,
    resolver_id: null,
    resolver_api_token_id: null,
    secret_revoked: false,
    severity: "high",
    validity: "valid",
    resolved_at: null,
    share_url: "https://dashboard.gitguardian.com/share/PLANT-SHARE-4",
    tags: ["FROM_HISTORICAL_SCAN", { v: "PLANT-12" }],
    custom_tags: [{ key: "PLANT-CT" }],
    feedback_list: [{ answers: "PLANT-6" }],
    incident_name: "Slack Bot Token in acme/api",
    risk_score: 80,
    severity_rule_id: 9,
    due_at: null,
    is_vaulted: false,
    public_exposure: { status: "PLANT-PUBLIC" },
    destination_tickets: [{ url: "PLANT-TICKET" }],
    secret_value: "PLANT-7",
    occurrences: [{ matches: [{ name: "PLANT-11" }] }],
    ...overrides,
  };
}

export function plantedOccurrence(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: 9001,
    incident_id: 4242,
    kind: "realtime",
    source: {
      id: 55,
      url: "https://github.com/acme/api",
      type: "github",
      full_name: "acme/api",
      full_path: "acme/api",
      health: "safe",
      provider_metadata: { x: "PLANT-10" },
      deleted: false,
    },
    author_name: "Eric",
    author_info: "PLANT-8",
    date: "2026-12-01T09:00:00Z",
    url: "https://github.com/acme/api/blob/abc/config.py#L3",
    matches: [{ name: "PLANT-MATCH-5", indice_start: 3 }],
    tags: ["PLANT-OCC-TAG"],
    incident_name: "Slack Bot Token in acme/api",
    sha: "abc123",
    presence: "present",
    filepath: "config.py",
    change_type: "add",
    secret_value: "PLANT-7",
    ...overrides,
  };
}

/** Run `fn` with the connector configured; `env` adds to or overrides what is set. */
export function configured<T>(fn: () => Promise<T>, env: Record<string, string | undefined> = {}) {
  return withEnv(
    { GITGUARDIAN_API_KEY: "gg_test_key", GITGUARDIAN_API_URL: undefined, ...env },
    fn,
  );
}
