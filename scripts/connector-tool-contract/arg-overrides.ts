/** Per-connector argument values the schema fixture cannot make up. */

/**
 * Argument values a Zod schema cannot express, per connector.
 *
 * `z.string().min(1)` is satisfied by `"x"`, but a Firebase app id is
 * `1:<projectNumber>:<platform>:<hash>` and the connector derives the project
 * number from its second segment. The generic fixture is therefore rejected
 * before any credential is read, which made every credential assertion for that
 * connector vacuous. An override here is narrower and more honest than loosening
 * the assertions for everyone.
 */
export const ARG_OVERRIDES = new Map<string, Record<string, unknown>>([
  // Google Calendar's event window is two RFC 3339 times with an offset, the second after the first;
  // an event's start and end are the same, as objects, and an update needs a field to change.
  [
    "google-calendar",
    {
      timeMin: "2026-11-11T00:00:00Z",
      timeMax: "2026-11-12T00:00:00Z",
      start: { dateTime: "2026-11-11T09:00:00Z" },
      end: { dateTime: "2026-11-11T10:00:00Z" },
      summary: "contract",
    },
  ],
  // Jira's transition id is a numeric string (`/^\d+$/`), which no generic string satisfies; the
  // assign tool's issue key is `ENG-7` or a numeric id, and its account id a Jira account id.
  ["jira", { transitionId: "31", issueKey: "ENG-7", accountId: "5b10a2844c20165700ede21g" }],
  // Semgrep's finding id is a union (a number or a string of digits), which no generic value satisfies.
  ["semgrep", { findingId: 102 }],
  // GitGuardian: a resolve needs secret_revoked and an ignore needs ignore_reason; the fixture's first status is RESOLVED.
  ["gitguardian", { status: "RESOLVED", secret_revoked: true }],
  // Kubecost's budget create needs a workload record (which no generic value fills) and a reset
  // day that fits its interval (the fixture's first interval is weekly, so 0..6).
  [
    "kubecost",
    { values: { namespace: ["contract"] }, interval: "weekly", intervalDay: 1, spendLimit: 1 },
  ],
  // monday.com ids are digits, which no generic string is.
  ["monday", { boardId: "42", itemId: "555", columnId: "text", userIds: ["11"] }],
  // An assignee is one sign-in address, and an update needs something to change.
  ["azure-devops", { title: "Contract", assignee: "ada@example.com" }],
  // An Okta user id is `00u` and 17 more characters.
  ["okta", { userId: "00u118oQYT4TBGuay0g4" }],
  // CloudHealth's ids each have a fixed form, which no generic string has.
  [
    "cloudhealth",
    {
      perspectiveId: "181",
      anomalyId: "crn:1:cost-anomaly/customer=1|service=x",
      budgetId: "crn:1:budget/00000000-0000-4000-8000-000000000000",
      fiscalStart: "2027-01",
      entries: Array.from({ length: 12 }, (_, i) => ({
        month: `2027-${String(i + 1).padStart(2, "0")}`,
        amount: 1,
      })),
    },
  ],
  // Flexera's budget months, segments and changed amounts are lists of values that must fit each other.
  [
    "flexera",
    {
      dimensions: [],
      yearMonths: ["2027-01"],
      segments: [{ dimensionValues: [], budgetAmounts: [1] }],
      amounts: [{ dimensionValues: [], month: "2027-01", amount: 1 }],
      startMonth: "2026-12",
      endMonth: "2026-12",
      snoozedUntil: undefined,
    },
  ],
  // CloudZero's budget months are `YYYY-MM` inside a list of objects, which no generic value fills;
  // the seed also gives a budget update something to change.
  ["cloudzero", { monthlyLimits: [{ month: "2027-01", amount: 1 }] }],
  // Datadog's budget entries are a list of objects, which no generic value fills; the seed also
  // gives a budget update something to change.
  ["datadog", { entries: [{ month: "2027-01", amount: 1 }] }],
  // Vantage's budget create needs a workspace, or it refuses before any request and the HTTP
  // assertions below would have nothing to check; its periods are days that must exist.
  [
    "vantage",
    {
      workspaceToken: "wrkspc_contract",
      periods: [{ startDate: "2027-01-01", endDate: "2027-01-31", amount: 1 }],
    },
  ],
  // Discord channel ids are snowflakes (17-20 digits).
  ["discord", { channelId: "123456789012345678" }],
  // LaunchDarkly rollout weights are a list of objects that must total exactly 100 percent.
  ["launchdarkly", { weights: [{ variationId: "v1", percent: 100 }] }],
  ["firebase", { appId: "1:1234567890:android:abcdef0123456789" }],
  // Slack's modal `view` must be an object whose `type` is "modal"; no generic object satisfies that.
  ["slack", { view: { type: "modal" } }],
  // An EC2 instance id is `i-` and hex digits.
  [
    "aws",
    {
      instanceId: "i-0123456789abcdef0",
      // The cost tools: a currency, ARNs of a set form, and a write with something to change.
      currency: "USD",
      amount: 1,
      monitorArn: "arn:aws:ce::123456789012:anomalymonitor/m-1",
      monitorArns: ["arn:aws:ce::123456789012:anomalymonitor/m-1"],
      subscriptionArn: "arn:aws:ce::123456789012:anomalysubscription/s-1",
      dimension: "SERVICE",
      emails: ["ops@example.com"],
      thresholdAbsolute: 1,
      tags: [{ key: "team", status: "Active" }],
    },
  ],
  // azure cost tools: an ARM scope, a subscription GUID, an Advisor recommendation's ARM id, a
  // budget start on the first of a month and an alert with somewhere to go.
  [
    "azure",
    {
      scope: "/subscriptions/00000000-0000-0000-0000-000000000000",
      subscriptionId: "00000000-0000-0000-0000-000000000000",
      id: "/subscriptions/00000000-0000-0000-0000-000000000000/providers/Microsoft.Advisor/recommendations/r1",
      startDate: "2026-12-01",
      amount: 100,
      alerts: [{ threshold: 80, contactEmails: ["fin@example.com"] }],
    },
  ],
  // gcp cost tools: a billing account id, full budget and cost recommendation names, a recommender
  // parent and location, an export table, and a budget create that passes refuseBefore.
  [
    "gcp",
    {
      billingAccountId: "01A2B3-C4D5E6-F7A8B9",
      budget: "billingAccounts/01A2B3-C4D5E6-F7A8B9/budgets/b-1",
      recommendation:
        "projects/acme-prod/locations/global/recommenders/google.compute.IdleResourceRecommender/recommendations/r1",
      parent: "projects/acme-prod",
      location: "global",
      recommender: "google.compute.IdleResourceRecommender",
      exportTable: "acme-prod.billing.gcp_billing_export_v1_01A2B3_C4D5E6_F7A8B9",
      displayName: "Team",
      amount: 100,
      currency: "USD",
      thresholds: [{ percent: 90 }],
    },
  ],
  // kubernetes: the plan and diff hashes are 64 lower-case hex digits.
  ["kubernetes", { planSha256: "a".repeat(64), diffSha256: "a".repeat(64) }],
  // iac: a saved plan's hash is 64 lower-case hex digits and a change set is named by its ARN.
  [
    "iac",
    {
      planSha256: "a".repeat(64),
      changeSetId:
        "arn:aws:cloudformation:us-east-1:123456789012:changeSet/nimbus-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-0123456789ab/11111111-2222-3333-4444-555555555555",
    },
  ],
  // The commit tools take a list of {path, content} objects and a full 40-hex head sha.
  [
    "github",
    {
      repoFull: "acme/api",
      files: [{ path: "a.txt", content: "x" }],
      paths: ["a.txt"],
      expectedHeadSha: "a".repeat(40),
    },
  ],
  // The commit tools take a list of {path, content} objects and a full 40-hex head sha.
  [
    "gitlab",
    {
      files: [{ path: "a.txt", content: "x" }],
      paths: ["a.txt"],
      expectedHeadSha: "a".repeat(40),
    },
  ],
  // CircleCI's pipeline and workflow ids are `z.uuid()`; no generic string
  // satisfies that.
  [
    "circleci",
    {
      pipelineId: "00000000-0000-4000-8000-000000000000",
      workflowId: "00000000-0000-4000-8000-000000000000",
    },
  ],
]);
