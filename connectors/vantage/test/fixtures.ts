import { withEnv } from "../../../scripts/connector-tool-harness.ts";
/**
 * Fixtures for the Vantage connector tests.
 *
 * THESE ARE DOCUMENTATION-SHAPED FIXTURES, NOT LIVE RECORDINGS. Every shape below was written from
 * Vantage's published OpenAPI file (https://api.vantage.sh/v2/oas_v3.json, OpenAPI 3.0.1, API
 * version 2.0.0, read 2026-11-12) and its documented response examples. No request was ever made
 * to a real Vantage account and no real token appears anywhere in this repo. The reply shapes have
 * not been checked against a live account (UNVERIFIED).
 *
 * Findings from the OpenAPI file that the connector and its tests rely on:
 *
 * - R1 `groupings` (GET /costs): `style: form`, `explode: false`, an array of strings, and the
 *   description says "join as comma separated values: groupings=provider,service,region". So ONE
 *   query parameter holding a comma-joined list.
 * - R2 grouped keys (Cost schema): the groupable fields (`provider`, `account_id`, `service`,
 *   `region`, `resource_id`, `charge_type`, ...) are top-level keys of a cost row. Where a custom
 *   `tag:<key>` grouping lands is NOT in the OpenAPI file; one live account's reply (2026-11-25)
 *   showed a `tags` array of `"<key>:<value>"` strings, which `src/cost-row.ts` reads.
 * - R3 `start_date` / `end_date`: plain strings, "ISO 8601 formatted", no `format` declared. The
 *   connector sends `YYYY-MM-DD` (UTC). Whether a full datetime is also accepted is not stated.
 * - R5 `links.next` (Links schema): a nullable string URL; the documented last-page example has
 *   `next: null`. The connector treats a non-empty string as "more pages" and anything else as the
 *   last page, and never fetches that URL (it requests `page=N+1` itself).
 * - R6 security: a single `oauth2` scheme (clientCredentials, scopes `read` / `write`) with every
 *   read operation requiring `read`. The file does NOT show `Authorization: Bearer`; that comes
 *   from the authentication docs page (https://docs.vantage.sh/api/authentication). UNVERIFIED
 *   against a live account.
 * - R7 GET /cost_reports/{cost_report_token}: returns a CostReport (`token`, `title`, `workspace_token`,
 *   `groupings` as one string such as "provider, service", `filter`, `start_date`, `end_date`,
 *   `date_interval`, `date_bin`, `settings`, ...).
 * - R8 GET /recommendations: `{ links, recommendations: [...] }`, with `status`, `page`, `limit`
 *   (max 1000) and `workspace_token` query parameters. 429 is not listed among the operation's
 *   documented responses and the `x-rate-limit-reset` header is from the rate-limiting docs page
 *   (UNVERIFIED).
 */

/** GET /costs page 1: the OpenAPI response example's row keys, with a `next` link. */
export const COSTS_PAGE_ONE = {
  links: {
    self: "https://api.vantage.sh/v2/costs?cost_report_token=rprt_example",
    first: "https://api.vantage.sh/v2/costs?cost_report_token=rprt_example&page=1",
    next: "https://api.vantage.sh/v2/costs?cost_report_token=rprt_example&page=2",
    last: null,
    prev: null,
  },
  total_cost: { amount: "500.0", currency: "USD" },
  costs: [
    {
      accrued_at: "2023-06-05",
      amount: "100.0",
      currency: "USD",
      provider: "aws",
      account_id: "mock_56789",
      service: "AmazonSNS",
    },
    {
      accrued_at: "2023-06-04",
      amount: "100.0",
      currency: "USD",
      provider: "aws",
      account_id: "mock_56789",
      service: "AmazonSNS",
    },
  ],
} as const;

/** GET /costs last page: `links.next` is null (the documented last-page example). */
export const COSTS_LAST_PAGE = {
  links: {
    self: "https://api.vantage.sh/v2/costs?cost_report_token=rprt_example&page=2",
    first: "https://api.vantage.sh/v2/costs?cost_report_token=rprt_example&page=1",
    next: null,
    last: null,
    prev: "https://api.vantage.sh/v2/costs?cost_report_token=rprt_example&page=1",
  },
  total_cost: { amount: "500.0", currency: "USD" },
  costs: [
    {
      accrued_at: "2023-06-03",
      amount: "300.0",
      currency: "USD",
      provider: "gcp",
      account_id: "mock_12345",
      service: "Compute Engine",
    },
  ],
} as const;

/** GET /costs with no `links` key at all: the schema marks `links` optional (R5). */
export const COSTS_NO_LINKS = {
  total_cost: { amount: "0.0", currency: "USD" },
  costs: [],
} as const;

/** GET /recommendations: the Recommendation schema's field list (R8). */
export const RECOMMENDATIONS_PAGE = {
  links: {
    self: "https://api.vantage.sh/v2/recommendations?status=active&page=1",
    first: "https://api.vantage.sh/v2/recommendations?status=active&page=1",
    next: "https://api.vantage.sh/v2/recommendations?status=active&page=2",
    last: null,
    prev: null,
  },
  recommendations: [
    {
      token: "rec_example_1",
      type: "aws:ec2:co-rightsizing",
      category: "ec2_compute_optimizer_recommender",
      workspace_token: "wrkspc_example",
      provider: "aws",
      provider_account_id: "123456789012",
      service: "Amazon EC2",
      description: "Rightsize an over-provisioned EC2 instance",
      documentation_url: "https://handbook.vantage.sh/aws/services/ec2-pricing/",
      potential_savings: "100.00",
      resources_affected_count: 3,
      currency_code: "USD",
      currency_symbol: "$",
      created_at: "2026-11-01T00:00:00Z",
    },
    {
      token: "rec_example_2",
      type: "aws:s3:intelligent-tiering",
      category: "s3_intelligent_tiering",
      workspace_token: "wrkspc_example",
      provider: "aws",
      provider_account_id: "123456789012",
      service: "Amazon S3",
      description: "Move cold buckets to Intelligent-Tiering",
      documentation_url: null,
      potential_savings: "25.50",
      resources_affected_count: 1,
      currency_code: "USD",
      currency_symbol: "$",
      created_at: "2026-11-02T00:00:00Z",
    },
  ],
} as const;

/** GET /recommendations last page. */
export const RECOMMENDATIONS_LAST_PAGE = {
  links: { self: "https://api.vantage.sh/v2/recommendations?status=active&page=2", next: null },
  recommendations: [],
} as const;

/** GET /cost_reports/{token}: a subset of the CostReport schema (R7). */
export const COST_REPORT = {
  token: "rprt_example",
  title: "Production Environment",
  workspace_token: "wrkspc_example",
  filter: null,
  groupings: "provider, service",
  start_date: "2024-07-01",
  end_date: "2024-07-15",
  date_interval: "last_30_days",
  date_bin: "day",
  chart_type: "bar",
  created_at: "2021-07-09T00:00:00Z",
} as const;

/**
 * GET /budgets/{token}?include_performance=true: the Budget schema's fields (OpenAPI file, read
 * 2026-12-21). Response amounts are strings. UNVERIFIED against a live account.
 */
export const BUDGET = {
  token: "bdgt_example",
  name: "Production",
  type: "cost",
  workspace_token: "wrkspc_example",
  cost_report_token: "rprt_example",
  created_at: "2026-01-01T00:00:00Z",
  child_budget_tokens: [],
  period_cadence: { starts_at: "2026-01-01", interval_count: 1, interval_unit: "month" },
  periods: [
    { start_at: "2026-11-01", end_at: "2026-11-30", amount: "1000.00" },
    { start_at: "2026-12-01", end_at: "2026-12-31", amount: "1234.50" },
  ],
  performance: [
    { date: "2026-11-30", actual: "980.00", amount: "1000.00" },
    { date: "2026-12-01", actual: "100.00", amount: "1234.50" },
    { date: "2026-12-14", actual: "900.25", amount: "1234.50" },
  ],
} as const;

/** GET /budgets page 1, with a `next` link and one budget without a token. */
export const BUDGETS_PAGE_ONE = {
  links: {
    self: "https://api.vantage.sh/v2/budgets?page=1",
    next: "https://api.vantage.sh/v2/budgets?page=2",
  },
  budgets: [BUDGET, { name: "No token" }],
} as const;

/** GET /budgets last page. */
export const BUDGETS_LAST_PAGE = {
  links: { self: "https://api.vantage.sh/v2/budgets?page=2", next: null },
  budgets: [],
} as const;

/**
 * GET /anomaly_alerts/{token}: the AnomalyAlert schema's fields (OpenAPI file, read 2026-12-21),
 * every value a string. `status` values are not enumerated there (UNVERIFIED).
 */
export const ANOMALY_ALERT = {
  token: "anmly_alrt_example",
  created_at: "2026-12-10T08:00:00Z",
  alerted_at: "2026-12-10T09:00:00Z",
  category: "Compute",
  service: "Amazon EC2",
  provider: "aws",
  amount: "512.40",
  previous_amount: "120.00",
  seven_day_average: "131.75",
  status: "active",
  feedback: null,
  resources: ["i-0abc", "i-0def"],
  cost_report_token: "rprt_example",
} as const;

/** GET /anomaly_alerts page 1, with a `next` link and one alert without a token. */
export const ANOMALY_ALERTS_PAGE_ONE = {
  links: { next: "https://api.vantage.sh/v2/anomaly_alerts?page=2" },
  anomaly_alerts: [ANOMALY_ALERT, { service: "No token" }],
} as const;

/** A token-shaped string for tests. Not a real credential. */
export const TEST_TOKEN = "vantage-test-token-not-real";

/** Run `fn` with the connector configured; `env` adds to or overrides what is set. */
export function configured<T>(fn: () => Promise<T>, env: Record<string, string | undefined> = {}) {
  return withEnv({ VANTAGE_API_TOKEN: TEST_TOKEN, VANTAGE_WORKSPACE_TOKEN: undefined, ...env }, fn);
}
