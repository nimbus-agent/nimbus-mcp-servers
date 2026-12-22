/**
 * Every write tool's STANDALONE gate, asserted one tool at a time.
 *
 * Outside the gateway the consent kit checks each mutation against
 * `NIMBUS_MCP_<SERVICE>_WRITE_SCOPE` before it asks a human, using the target the tool's own
 * `scopeTargetOf` derives from its arguments. That derivation IS the allow-list: a tool that scoped
 * its writes by the wrong argument would let an operator's `repo:acme/api` authorise a mutation
 * somewhere else. Almost nothing exercised it, because every other tools test runs in gateway
 * mode, where the gateway is the gate and the scope is never read.
 *
 * So for every write tool this asserts, with no request and no subprocess allowed:
 *
 *   - OUT of scope: a scope naming the same kind with a different value refuses, naming exactly the
 *     target, before any prompt;
 *   - IN scope: the exact term clears the scope check — the human is asked, about the tool's own
 *     action type — and a declined prompt still sends nothing.
 *
 * Together those pin both halves of the target, kind and value, and the action type the human is
 * shown. The variable is derived from the connector id, which is what the docs promise; writing the
 * table found two connectors whose writes could not be enabled at all (apple's two registrars that
 * each rejected the other's scope kind, and argocd reading `NIMBUS_MCP_APP_WRITE_SCOPE`).
 *
 * The table is checked against the tree in both directions — the connectors that register a write
 * tool, and each one's write tools as an eliciting client sees them — so a new write tool fails here
 * until its scope target is written down.
 */

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { registerAppleTools } from "../connectors/apple/src/tools.ts";
import { registerArgocdTools } from "../connectors/argocd/src/server.ts";
import { registerAwsTools } from "../connectors/aws/src/tools.ts";
import { registerAzureTools } from "../connectors/azure/src/tools.ts";
import { registerBigeyeTools } from "../connectors/bigeye/src/server.ts";
import { registerBitbucketTools } from "../connectors/bitbucket/src/tools.ts";
import { registerBitriseTools } from "../connectors/bitrise/src/tools.ts";
import { registerCircleciTools } from "../connectors/circleci/src/tools.ts";
import { registerCloudzeroTools } from "../connectors/cloudzero/src/tools.ts";
import { registerCodemagicTools } from "../connectors/codemagic/src/tools.ts";
import { registerConfluenceTools } from "../connectors/confluence/src/tools.ts";
import { registerDiscordTools } from "../connectors/discord/src/tools.ts";
import { registerFastmailTools } from "../connectors/fastmail/src/tools.ts";
import { registerFirebaseTools } from "../connectors/firebase/src/tools.ts";
import { registerFlagsmithTools } from "../connectors/flagsmith/src/tools.ts";
import { registerFluxTools } from "../connectors/flux/src/server.ts";
import { registerGcpTools } from "../connectors/gcp/src/tools.ts";
import { registerGitguardianTools } from "../connectors/gitguardian/src/tools.ts";
import { registerGithubTools } from "../connectors/github/src/tools.ts";
import { registerGithubActionsTools } from "../connectors/github-actions/src/tools.ts";
import { registerGitlabTools } from "../connectors/gitlab/src/tools.ts";
import { registerGmailTools } from "../connectors/gmail/src/tools.ts";
import { registerGoogleCalendarTools } from "../connectors/google-calendar/src/tools.ts";
import { registerGoogleDriveTools } from "../connectors/google-drive/src/tools.ts";
import { registerIacTools } from "../connectors/iac/src/tools.ts";
import { registerImapTools } from "../connectors/imap/src/tools.ts";
import { registerJenkinsTools } from "../connectors/jenkins/src/tools.ts";
import { registerJiraTools } from "../connectors/jira/src/tools.ts";
import { registerKubecostTools } from "../connectors/kubecost/src/tools.ts";
import { registerKubernetesTools } from "../connectors/kubernetes/src/tools.ts";
import { registerLaunchdarklyTools } from "../connectors/launchdarkly/src/tools.ts";
import { registerLinearTools } from "../connectors/linear/src/tools.ts";
import { registerLookerTools } from "../connectors/looker/src/server.ts";
import { registerMlflowTools } from "../connectors/mlflow/src/server.ts";
import { registerMonteCarloTools } from "../connectors/monte-carlo/src/server.ts";
import { registerNetlifyTools } from "../connectors/netlify/src/tools.ts";
import { registerNotionTools } from "../connectors/notion/src/tools.ts";
import { registerObsidianTools } from "../connectors/obsidian/src/tools.ts";
import { registerOnedriveTools } from "../connectors/onedrive/src/tools.ts";
import { registerOutlookTools } from "../connectors/outlook/src/tools.ts";
import { registerPagerdutyTools } from "../connectors/pagerduty/src/tools.ts";
import { registerPowerBiTools } from "../connectors/powerbi/src/server.ts";
import { registerProtonmailTools } from "../connectors/protonmail/src/tools.ts";
import { registerSemgrepTools } from "../connectors/semgrep/src/tools.ts";
import { registerSlackTools } from "../connectors/slack/src/tools.ts";
import { registerSnowflakeTools } from "../connectors/snowflake/src/server.ts";
import { registerSonarqubeTools } from "../connectors/sonarqube/src/tools.ts";
import { registerSplitTools } from "../connectors/split/src/tools.ts";
import { registerTableauTools } from "../connectors/tableau/src/server.ts";
import { registerTeamsTools } from "../connectors/teams/src/tools.ts";
import { registerTestflightTools } from "../connectors/testflight/src/tools.ts";
import { registerUnleashTools } from "../connectors/unleash/src/tools.ts";
import { registerVantageTools } from "../connectors/vantage/src/tools.ts";
import { registerVercelTools } from "../connectors/vercel/src/tools.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../shared/connector-mode.ts";
import { registersWriteTool } from "../standalone/src/launcher.ts";
import { connectorDirs } from "./check-connector-consent.ts";
import {
  type ConnectorRegistrar,
  captureStandaloneTools,
  type StandaloneCapture,
  stubFetch,
  stubSpawn,
  withEnv,
} from "./connector-tool-harness.ts";
import { fixtureFor, type ParsableSchema } from "./tool-arg-fixture.ts";

const ROOT = join(fileURLToPath(import.meta.url), "..", "..");

/**
 * A collaborator any call to which fails the test: the mail and calendar connectors take their
 * clients injected, and nothing this file does may reach one.
 */
const UNREACHABLE: never = new Proxy(
  {},
  {
    get: () => () => {
      throw new Error("a write reached its client before consent");
    },
  },
) as never;

/** One write tool, the arguments it is called with, and the scope term they must name. */
type WriteCase = readonly [
  tool: string,
  mutates: string,
  args: Record<string, unknown>,
  target: string,
];

/** Three distinct keys, so a scope built from the wrong two of them fails. */
const LD_FLAG = { projectKey: "proj-x", environmentKey: "env-y", flagKey: "flag-z" };
const LD_TARGET = "flag:proj-x/env-y/flag-z";
const SPLIT_FLAG = { workspaceId: "ws-x", environment: "env-y", splitName: "flag_z" };
const SPLIT_TARGET = "flag:ws-x/env-y/flag_z";
const MAIL_TO = { to: "ada@example.com" };
/**
 * A repo no tool source may contain as a literal: a scope target hard-coded to a "typical" repo
 * (acme/api, group/repo) must fail here, not coincide with the fixture and pass.
 */
const GITHUB_REPO = { owner: "zeta-labs", repo: "quokka" };
const GCP_RECOMMENDATION =
  "projects/acme-prod/locations/global/recommenders/google.compute.IdleResourceRecommender/recommendations/r1";

/** Google Calendar event times: an ordered pair `fixtureFor` cannot guess, or refuseBefore refuses. */
const GCAL_TIMES = {
  start: { dateTime: "2026-01-01T09:00:00Z" },
  end: { dateTime: "2026-01-01T10:00:00Z" },
};
/** iCloud event times are format-checked (UTC `YYYYMMDDTHHMMSSZ`), which `fixtureFor` cannot guess. */
const ICLOUD_TIMES = { start: "20260101T000000Z", end: "20260101T010000Z" };
/** Azure: an ARM scope and an Advisor recommendation's ARM id, which no generic string satisfies. */
const AZURE_SCOPE = "/subscriptions/00000000-0000-0000-0000-000000000000";
const AZURE_RECOMMENDATION = `${AZURE_SCOPE}/resourceGroups/rg/providers/Microsoft.Compute/virtualMachines/vm/providers/Microsoft.Advisor/recommendations/r1`;

/** iac: an absolute plan path, and a change set made for exactly `IAC_TEMPLATE`. */
const IAC_PLAN_DIR = join(tmpdir(), "nimbus-write-scope", "plan-id");
const IAC_TEMPLATE = "{}";
const IAC_DEPLOY_ARN = `arn:aws:cloudformation:us-east-1:123456789012:changeSet/nimbus-${createHash("sha256").update(IAC_TEMPLATE).digest("hex")}-0123456789ab/11111111-2222-3333-4444-555555555555`;

/**
 * A one-object manifest `k8s_manifest_apply` accepts in namespace `shop`, and its plan hash: the
 * context and namespace are bound into it (`nimbus-k8s-manifest-v2`, LF, context, LF, namespace, LF,
 * manifest).
 */
const K8S_CONTEXT = "scope-test";
const K8S_MANIFEST = "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: web\n  namespace: shop\n";
const K8S_PLAN_SHA256 = createHash("sha256")
  .update(`nimbus-k8s-manifest-v2\n${K8S_CONTEXT}\nshop\n${K8S_MANIFEST}`, "utf8")
  .digest("hex");

/** Write tools no consent can unlock, and the refusal they answer with in standalone mode. */
const ALWAYS_REFUSED: Readonly<Record<string, string>> = {
  iac_pulumi_up:
    "iac_pulumi_up is refused: Pulumi saved update plans are documented as experimental, so no plan-bound apply exists (OR-W34-2)",
};

/**
 * Every connector that registers a write tool, with each write tool's expected scope target.
 *
 * Arguments name only what the target is derived from; `fixtureFor` supplies the rest. A tool
 * whose target falls back to a default when an argument is omitted is listed twice, with and
 * without it.
 */
const WRITES: Readonly<
  Record<string, { readonly register: ConnectorRegistrar; readonly cases: readonly WriteCase[] }>
> = {
  apple: {
    register: (server: never) =>
      registerAppleTools(server, {
        client: UNREACHABLE,
        mailer: UNREACHABLE,
        draftAppender: UNREACHABLE,
        // Only the discovery cache a delete's scope target reads is reachable; any request is not.
        calendar: {
          knownCalendars: () => [
            { url: "https://caldav.test/calendars/work", displayName: "Work" },
          ],
          listCalendars: UNREACHABLE,
          listEvents: UNREACHABLE,
          putEvent: UNREACHABLE,
          getEvent: UNREACHABLE,
          deleteEvent: UNREACHABLE,
        },
        now: () => "20260101T000000Z",
      }),
    cases: [
      ["apple_mail_send", "apple.mail.send", MAIL_TO, "recipient:ada@example.com"],
      ["apple_mail_draft_create", "apple.mail.draft.create", MAIL_TO, "recipient:ada@example.com"],
      [
        "apple_calendar_event_create",
        "apple.calendar.event.create",
        { calendar: "Work", ...ICLOUD_TIMES },
        "calendar:Work",
      ],
      [
        "apple_calendar_event_create",
        "apple.calendar.event.create",
        ICLOUD_TIMES,
        "calendar:default",
      ],
      [
        "apple_calendar_event_delete",
        "apple.calendar.event.delete",
        { href: "https://caldav.test/calendars/work/evt-1.ics" },
        "calendar:Work",
      ],
    ],
  },
  argocd: {
    register: registerArgocdTools,
    cases: [
      ["argocd_app_sync", "argocd.app.sync", { name: "web" }, "app:web"],
      ["argocd_app_rollback", "argocd.app.rollback", { name: "web" }, "app:web"],
    ],
  },
  aws: {
    register: registerAwsTools,
    cases: [
      [
        "aws_ec2_instance_start",
        "aws.ec2.instance.start",
        { instanceIds: "i-0abc" },
        "instance:i-0abc",
      ],
      [
        "aws_ec2_instance_stop",
        "aws.ec2.instance.stop",
        { instanceIds: "i-0abc" },
        "instance:i-0abc",
      ],
      ["aws_ecs_service_update", "aws.ecs.service.update", { cluster: "prod" }, "cluster:prod"],
      ["aws_lambda_invoke", "aws.lambda.invoke", { functionName: "resize" }, "function:resize"],
      [
        "aws_budget_create",
        "aws.budget.create",
        { name: "team-web", amount: 100, currency: "USD" },
        "budget:team-web",
      ],
      [
        "aws_budget_update",
        "aws.budget.update",
        { name: "team-web", amount: 200 },
        "budget:team-web",
      ],
      ["aws_budget_delete", "aws.budget.delete", { name: "team-web" }, "budget:team-web"],
      [
        "aws_cost_anomaly_monitor_create",
        "aws.cost.anomaly_monitor.create",
        { name: "svc", dimension: "SERVICE" },
        "anomaly-monitor:svc",
      ],
      [
        "aws_cost_anomaly_monitor_update",
        "aws.cost.anomaly_monitor.update",
        { monitorArn: "arn:aws:ce::123456789012:anomalymonitor/m-1", name: "svc2" },
        "anomaly-monitor:" + "arn:aws:ce::123456789012:anomalymonitor/m-1",
      ],
      [
        "aws_cost_anomaly_monitor_delete",
        "aws.cost.anomaly_monitor.delete",
        { monitorArn: "arn:aws:ce::123456789012:anomalymonitor/m-1" },
        "anomaly-monitor:" + "arn:aws:ce::123456789012:anomalymonitor/m-1",
      ],
      [
        "aws_cost_anomaly_subscription_create",
        "aws.cost.anomaly_subscription.create",
        {
          name: "daily",
          monitorArns: ["arn:aws:ce::123456789012:anomalymonitor/m-1"],
          frequency: "DAILY",
          emails: ["ops@example.com"],
          thresholdAbsolute: 10,
        },
        "anomaly-subscription:daily",
      ],
      [
        "aws_cost_anomaly_subscription_update",
        "aws.cost.anomaly_subscription.update",
        { subscriptionArn: "arn:aws:ce::123456789012:anomalysubscription/s-1", name: "renamed" },
        "anomaly-subscription:" + "arn:aws:ce::123456789012:anomalysubscription/s-1",
      ],
      [
        "aws_cost_anomaly_subscription_delete",
        "aws.cost.anomaly_subscription.delete",
        { subscriptionArn: "arn:aws:ce::123456789012:anomalysubscription/s-1" },
        "anomaly-subscription:" + "arn:aws:ce::123456789012:anomalysubscription/s-1",
      ],
      [
        "aws_cost_allocation_tag_update",
        "aws.cost.allocation_tag.update",
        { tags: [{ key: "team", status: "Active" }] },
        "cost-allocation-tag:team",
      ],
    ],
  },
  azure: {
    register: registerAzureTools,
    cases: [
      [
        "azure_aks_node_pool_scale",
        "azure.aks.node_pool.scale",
        { resourceGroup: "rg-prod" },
        "resource_group:rg-prod",
      ],
      [
        "azure_app_service_restart",
        "azure.app_service.restart",
        { resourceGroup: "rg-prod" },
        "resource_group:rg-prod",
      ],
      // A budget is named within its scope, and a create or update must pass refuseBefore: a start
      // on the first of a month, an alert with somewhere to go, something to change.
      [
        "azure_budget_create",
        "azure.budget.create",
        {
          scope: AZURE_SCOPE,
          name: "team",
          amount: 100,
          startDate: "2026-12-01",
          alerts: [{ threshold: 80, contactEmails: ["fin@example.com"] }],
        },
        `budget:${AZURE_SCOPE}/team`,
      ],
      [
        "azure_budget_update",
        "azure.budget.update",
        { scope: AZURE_SCOPE, name: "team", amount: 200 },
        `budget:${AZURE_SCOPE}/team`,
      ],
      [
        "azure_budget_delete",
        "azure.budget.delete",
        { scope: AZURE_SCOPE, name: "team" },
        `budget:${AZURE_SCOPE}/team`,
      ],
      [
        "azure_advisor_recommendation_postpone",
        "azure.advisor.recommendation.postpone",
        { id: AZURE_RECOMMENDATION, days: 7 },
        `advisor-recommendation:${AZURE_RECOMMENDATION}`,
      ],
      [
        "azure_advisor_recommendation_dismiss",
        "azure.advisor.recommendation.dismiss",
        { id: AZURE_RECOMMENDATION },
        `advisor-recommendation:${AZURE_RECOMMENDATION}`,
      ],
      [
        "azure_advisor_recommendation_reactivate",
        "azure.advisor.recommendation.reactivate",
        { id: AZURE_RECOMMENDATION },
        `advisor-recommendation:${AZURE_RECOMMENDATION}`,
      ],
    ],
  },
  bigeye: {
    register: registerBigeyeTools,
    cases: [
      ["bigeye_issue_acknowledge", "bigeye.issue.acknowledge", { issueId: "41" }, "issue:41"],
      ["bigeye_issue_resolve", "bigeye.issue.resolve", { issueId: "41" }, "issue:41"],
    ],
  },
  bitbucket: {
    register: registerBitbucketTools,
    cases: [
      ["bitbucket_pr_merge", "bitbucket.pr.merge", { repoFull: "acme/api" }, "repo:acme/api"],
      [
        "bitbucket_pr_comment_create",
        "bitbucket.pr.comment.create",
        { repoFull: "acme/api" },
        "repo:acme/api",
      ],
    ],
  },
  circleci: {
    register: registerCircleciTools,
    cases: [
      [
        "circleci_pipeline_trigger",
        "circleci.pipeline.trigger",
        { projectSlug: "gh/acme/api" },
        "project:gh/acme/api",
      ],
      [
        "circleci_job_cancel",
        "circleci.job.cancel",
        { projectSlug: "gh/acme/api" },
        "project:gh/acme/api",
      ],
    ],
  },
  confluence: {
    register: registerConfluenceTools,
    cases: [
      ["confluence_page_create", "confluence.page.create", { spaceKey: "ENG" }, "space:ENG"],
      ["confluence_kb_append", "confluence.knowledge.write", { spaceKey: "ENG" }, "space:ENG"],
      ["confluence_page_update", "confluence.page.update", { pageId: "1234" }, "page:1234"],
      ["confluence_comment_add", "confluence.comment.add", { pageId: "1234" }, "page:1234"],
      ["confluence_page_append", "confluence.page.append", { pageId: "1234" }, "page:1234"],
    ],
  },
  discord: {
    register: registerDiscordTools,
    cases: [
      [
        "discord_message_post",
        "discord.message.post",
        { channelId: "123456789012345678" },
        "channel:123456789012345678",
      ],
    ],
  },
  fastmail: {
    register: (server: never) => registerFastmailTools(server, UNREACHABLE),
    cases: [["fastmail_mail_send", "fastmail.mail.send", MAIL_TO, "recipient:ada@example.com"]],
  },
  flagsmith: {
    register: registerFlagsmithTools,
    cases: [
      [
        "flagsmith_feature_state_set",
        "flagsmith.feature.state.set",
        { environmentKey: "env-y", featureId: 314 },
        "flag:env-y/314",
      ],
    ],
  },
  flux: {
    register: registerFluxTools,
    cases: [
      [
        "flux_kustomization_reconcile",
        "flux.kustomization.reconcile",
        { namespace: "apps" },
        "namespace:apps",
      ],
      [
        "flux_helmrelease_reconcile",
        "flux.helmrelease.reconcile",
        { namespace: "apps" },
        "namespace:apps",
      ],
    ],
  },
  gcp: {
    register: registerGcpTools,
    cases: [
      [
        "gcp_cloud_run_deploy",
        "gcp.cloud_run.deploy",
        { projectId: "acme-prod" },
        "project:acme-prod",
      ],
      [
        "gcp_gke_workload_restart",
        "gcp.gke.workload.restart",
        { projectId: "acme-prod" },
        "project:acme-prod",
      ],
      // A budget create must pass refuseBefore: an amount with its currency, and a threshold.
      [
        "gcp_budget_create",
        "gcp.budget.create",
        {
          billingAccountId: "01A2B3-C4D5E6-F7A8B9",
          displayName: "Team",
          amount: 100,
          currency: "USD",
          thresholds: [{ percent: 90 }],
        },
        "billing-account:01A2B3-C4D5E6-F7A8B9",
      ],
      [
        "gcp_budget_update",
        "gcp.budget.update",
        { budget: "billingAccounts/01A2B3-C4D5E6-F7A8B9/budgets/b-1", amount: 200 },
        "budget:billingAccounts/01A2B3-C4D5E6-F7A8B9/budgets/b-1",
      ],
      [
        "gcp_budget_delete",
        "gcp.budget.delete",
        { budget: "billingAccounts/01A2B3-C4D5E6-F7A8B9/budgets/b-1" },
        "budget:billingAccounts/01A2B3-C4D5E6-F7A8B9/budgets/b-1",
      ],
      [
        "gcp_recommendation_mark_claimed",
        "gcp.recommendation.mark_claimed",
        { recommendation: GCP_RECOMMENDATION },
        `recommendation:${GCP_RECOMMENDATION}`,
      ],
      [
        "gcp_recommendation_mark_succeeded",
        "gcp.recommendation.mark_succeeded",
        { recommendation: GCP_RECOMMENDATION },
        `recommendation:${GCP_RECOMMENDATION}`,
      ],
      [
        "gcp_recommendation_mark_failed",
        "gcp.recommendation.mark_failed",
        { recommendation: GCP_RECOMMENDATION },
        `recommendation:${GCP_RECOMMENDATION}`,
      ],
      [
        "gcp_recommendation_mark_dismissed",
        "gcp.recommendation.mark_dismissed",
        { recommendation: GCP_RECOMMENDATION },
        `recommendation:${GCP_RECOMMENDATION}`,
      ],
    ],
  },
  gitguardian: {
    register: registerGitguardianTools,
    // `fixtureFor` would pick RESOLVED, which is refused without secret_revoked.
    cases: [
      [
        "gitguardian_incident_set_status",
        "gitguardian.incident.set_status",
        { id: 4242, status: "RESOLVED", secret_revoked: true },
        "incident:4242",
      ],
    ],
  },
  github: {
    register: registerGithubTools,
    cases: [
      ["github_issue_create", "github.issue.create", GITHUB_REPO, "repo:zeta-labs/quokka"],
      ["github_pr_merge", "github.pr.merge", GITHUB_REPO, "repo:zeta-labs/quokka"],
      ["github_pr_close", "github.pr.close", GITHUB_REPO, "repo:zeta-labs/quokka"],
      ["github_branch_delete", "github.branch.delete", GITHUB_REPO, "repo:zeta-labs/quokka"],
      ["github_tag_create", "github.tag.create", GITHUB_REPO, "repo:zeta-labs/quokka"],
      [
        "github_issue_comment_create",
        "github.issue.comment.create",
        GITHUB_REPO,
        "repo:zeta-labs/quokka",
      ],
      ["github_issue_labels_add", "github.issue.labels.add", GITHUB_REPO, "repo:zeta-labs/quokka"],
      [
        "github_issue_assignees_add",
        "github.issue.assignees.add",
        GITHUB_REPO,
        "repo:zeta-labs/quokka",
      ],
      ["github_issue_state_set", "github.issue.state.set", GITHUB_REPO, "repo:zeta-labs/quokka"],
      ["github_branch_create", "github.branch.create", GITHUB_REPO, "repo:zeta-labs/quokka"],
      ["github_pr_create", "github.pr.create", GITHUB_REPO, "repo:zeta-labs/quokka"],
      ["github_pr_update", "github.pr.update", GITHUB_REPO, "repo:zeta-labs/quokka"],
      [
        "github_issue_labels_remove",
        "github.issue.labels.remove",
        GITHUB_REPO,
        "repo:zeta-labs/quokka",
      ],
      [
        "github_issue_assignees_remove",
        "github.issue.assignees.remove",
        GITHUB_REPO,
        "repo:zeta-labs/quokka",
      ],
      // A title: with neither title nor body the tool's refuseBefore refuses ahead of scope.
      [
        "github_issue_update",
        "github.issue.update",
        { ...GITHUB_REPO, title: "t" },
        "repo:zeta-labs/quokka",
      ],
      ["github_pr_review_create", "github.pr.review.create", GITHUB_REPO, "repo:zeta-labs/quokka"],
      [
        "github_file_commit",
        "github.file.commit",
        {
          ...GITHUB_REPO,
          files: [{ path: "a.txt", content: "x" }],
          expectedHeadSha: "a".repeat(40),
        },
        "repo:zeta-labs/quokka",
      ],
    ],
  },
  "github-actions": {
    register: registerGithubActionsTools,
    cases: [
      ["gha_run_trigger", "github_actions.run.trigger", GITHUB_REPO, "repo:zeta-labs/quokka"],
      ["gha_run_cancel", "github_actions.run.cancel", GITHUB_REPO, "repo:zeta-labs/quokka"],
    ],
  },
  gitlab: {
    register: registerGitlabTools,
    cases: [
      [
        "gitlab_mr_merge",
        "gitlab.mr.merge",
        { projectPath: "zeta-group/quokka" },
        "repo:zeta-group/quokka",
      ],
      [
        "gitlab_pipeline_retry",
        "gitlab.pipeline.retry",
        { projectPath: "zeta-group/quokka" },
        "repo:zeta-group/quokka",
      ],
      [
        "gitlab_pipeline_cancel",
        "gitlab.pipeline.cancel",
        { projectPath: "zeta-group/quokka" },
        "repo:zeta-group/quokka",
      ],
      [
        "gitlab_branch_create",
        "gitlab.branch.create",
        { projectPath: "zeta-group/quokka" },
        "repo:zeta-group/quokka",
      ],
      [
        "gitlab_mr_create",
        "gitlab.mr.create",
        { projectPath: "zeta-group/quokka" },
        "repo:zeta-group/quokka",
      ],
      [
        "gitlab_mr_update",
        "gitlab.mr.update",
        { projectPath: "zeta-group/quokka" },
        "repo:zeta-group/quokka",
      ],
      [
        "gitlab_commit_create",
        "gitlab.commit.create",
        {
          projectPath: "zeta-group/quokka",
          files: [{ path: "a.txt", content: "x" }],
          expectedHeadSha: "a".repeat(40),
        },
        "repo:zeta-group/quokka",
      ],
      ...(
        [
          ["gitlab_issue_create", "gitlab.issue.create"],
          ["gitlab_issue_note_create", "gitlab.issue.note.create"],
          ["gitlab_mr_note_create", "gitlab.mr.note.create"],
          ["gitlab_issue_labels_add", "gitlab.issue.labels.add"],
          ["gitlab_issue_assignees_add", "gitlab.issue.assignees.add"],
          ["gitlab_issue_state_set", "gitlab.issue.state.set"],
          ["gitlab_issue_labels_remove", "gitlab.issue.labels.remove"],
          ["gitlab_issue_assignees_remove", "gitlab.issue.assignees.remove"],
        ] as const
      ).map(
        ([tool, mutates]): WriteCase => [
          tool,
          mutates,
          { projectPath: "zeta-group/quokka" },
          "repo:zeta-group/quokka",
        ],
      ),
      // A title: with neither title nor description the tool's refuseBefore refuses ahead of scope.
      [
        "gitlab_issue_update",
        "gitlab.issue.update",
        { projectPath: "zeta-group/quokka", title: "t" },
        "repo:zeta-group/quokka",
      ],
    ],
  },
  gmail: {
    register: registerGmailTools,
    cases: [
      ["gmail_message_send", "gmail.message.send", MAIL_TO, "recipient:ada@example.com"],
      ["gmail_draft_create", "gmail.draft.create", MAIL_TO, "recipient:ada@example.com"],
      ["gmail_draft_send", "gmail.draft.send", { draftId: "r-123" }, "draft:r-123"],
      [
        "gmail_thread_archive",
        "gmail.thread.archive",
        { threadId: "18c2f0a1b2" },
        "thread:18c2f0a1b2",
      ],
    ],
  },
  "google-calendar": {
    register: registerGoogleCalendarTools,
    cases: [
      [
        "gcal_event_create",
        "google_calendar.event.create",
        { calendarId: "team-zeta@group.calendar.google.com", ...GCAL_TIMES },
        "calendar:team-zeta@group.calendar.google.com",
      ],
      ["gcal_event_create", "google_calendar.event.create", GCAL_TIMES, "calendar:primary"],
      // A summary: with nothing to change the tool's refuseBefore refuses ahead of scope.
      [
        "gcal_event_update",
        "google_calendar.event.update",
        { calendarId: "team-zeta@group.calendar.google.com", eventId: "evt-1", summary: "s" },
        "calendar:team-zeta@group.calendar.google.com",
      ],
      [
        "gcal_event_update",
        "google_calendar.event.update",
        { eventId: "evt-1", summary: "s" },
        "calendar:primary",
      ],
      [
        "gcal_event_delete",
        "google_calendar.event.delete",
        { calendarId: "team-zeta@group.calendar.google.com", eventId: "evt-1" },
        "calendar:team-zeta@group.calendar.google.com",
      ],
      [
        "gcal_event_delete",
        "google_calendar.event.delete",
        { eventId: "evt-1" },
        "calendar:primary",
      ],
    ],
  },
  "google-drive": {
    register: registerGoogleDriveTools,
    cases: [
      [
        "gdrive_file_create",
        "google_drive.file.create",
        { parentId: "folder-1" },
        "folder:folder-1",
      ],
      ["gdrive_file_create", "google_drive.file.create", {}, "folder:root"],
      ["gdrive_file_move", "google_drive.file.move", { fileId: "file-1" }, "file:file-1"],
      ["gdrive_file_trash", "google_drive.file.trash", { fileId: "file-1" }, "file:file-1"],
      ["gdrive_file_rename", "google_drive.file.rename", { fileId: "file-1" }, "file:file-1"],
    ],
  },
  iac: {
    register: registerIacTools,
    cases: [
      ...(["iac_terraform_apply", "iac_terraform_destroy"] as const).map(
        (tool): WriteCase => [
          tool,
          tool === "iac_terraform_apply" ? "iac.terraform.apply" : "iac.terraform.destroy",
          {
            workingDirectory: "infra/prod",
            planFile: join(
              IAC_PLAN_DIR,
              tool === "iac_terraform_apply" ? "plan.tfplan" : "destroy.tfplan",
            ),
            planSha256: "a".repeat(64),
          },
          "dir:infra/prod",
        ],
      ),
      ["iac_pulumi_up", "iac.pulumi.up", { workingDirectory: "infra/prod" }, "dir:infra/prod"],
      [
        "iac_terraform_init",
        "iac.terraform.init",
        { workingDirectory: "infra/prod" },
        "dir:infra/prod",
      ],
      [
        "iac_terraform_apply_refresh_only",
        "iac.terraform.apply_refresh_only",
        {
          workingDirectory: "infra/prod",
          planFile: join(IAC_PLAN_DIR, "refresh.tfplan"),
          planSha256: "a".repeat(64),
        },
        "dir:infra/prod",
      ],
      [
        "iac_cloudformation_deploy",
        "iac.cloudformation.deploy",
        { stackName: "web-stack", templateBody: IAC_TEMPLATE, changeSetId: IAC_DEPLOY_ARN },
        "stack:web-stack",
      ],
      [
        "iac_cloudformation_changeset_discard",
        "iac.cloudformation.changeset.discard",
        { stackName: "web-stack", changeSetId: IAC_DEPLOY_ARN },
        "stack:web-stack",
      ],
    ],
  },
  imap: {
    register: (server: never) => registerImapTools(server, UNREACHABLE, UNREACHABLE),
    cases: [["imap_mail_send", "imap.mail.send", MAIL_TO, "recipient:ada@example.com"]],
  },
  jenkins: {
    register: registerJenkinsTools,
    cases: [
      [
        "jenkins_build_trigger",
        "jenkins.build.trigger",
        { jobName: "web/deploy" },
        "job:web/deploy",
      ],
      ["jenkins_build_abort", "jenkins.build.abort", { jobName: "web/deploy" }, "job:web/deploy"],
    ],
  },
  jira: {
    register: registerJiraTools,
    cases: [
      ["jira_issue_create", "jira.issue.create", { projectKey: "ENG" }, "project:ENG"],
      ["jira_issue_update", "jira.issue.update", { issueKey: "ENG-7" }, "issue:ENG-7"],
      ["jira_comment_add", "jira.comment.add", { issueKey: "ENG-7" }, "issue:ENG-7"],
      [
        "jira_issue_assign",
        "jira.issue.assign",
        { issueKey: "ENG-7", accountId: null },
        "issue:ENG-7",
      ],
      [
        "jira_issue_transition",
        "jira.issue.transition",
        { issueKey: "ENG-7", transitionId: "31" },
        "issue:ENG-7",
      ],
      ["jira_ops_alert_acknowledge", "jira.ops.alert.acknowledge", { alertId: "A1" }, "alert:A1"],
      ["jira_ops_alert_close", "jira.ops.alert.close", { alertId: "A1" }, "alert:A1"],
    ],
  },
  cloudzero: {
    register: registerCloudzeroTools,
    // An update that moves the budget to another view needs both its `budget:` and its `view:`
    // target in scope; a case here names one target, so that pair is pinned in the connector's
    // own test (connectors/cloudzero/test/budget-writes.test.ts).
    cases: [
      [
        "cloudzero_budget_create",
        "cloudzero.budget.create",
        { viewId: "v_z", monthlyLimits: [{ month: "2027-01", amount: 1 }] },
        "view:v_z",
      ],
      [
        "cloudzero_budget_update",
        "cloudzero.budget.update",
        { budgetId: "b_z", name: "contract" },
        "budget:b_z",
      ],
      ["cloudzero_budget_delete", "cloudzero.budget.delete", { budgetId: "b_z" }, "budget:b_z"],
      ["cloudzero_insight_update", "cloudzero.insight.update", { insightId: "i_z" }, "insight:i_z"],
      [
        "cloudzero_recommendation_update",
        "cloudzero.recommendation.update",
        { recommendationId: "rec_z" },
        "recommendation:rec_z",
      ],
    ],
  },
  kubecost: {
    register: registerKubecostTools,
    cases: [
      [
        "kubecost_budget_create",
        "kubecost.budget.create",
        {
          name: "contract",
          budgetType: "allocations",
          values: { namespace: ["contract"] },
          interval: "monthly",
          intervalDay: 1,
          spendLimit: 1,
        },
        "instance:kubecost.test:9090",
      ],
      [
        "kubecost_budget_update",
        "kubecost.budget.update",
        { budgetId: "bdg_z", name: "contract" },
        "budget:bdg_z",
      ],
      ["kubecost_budget_delete", "kubecost.budget.delete", { budgetId: "bdg_z" }, "budget:bdg_z"],
    ],
  },
  kubernetes: {
    register: registerKubernetesTools,
    cases: [
      [
        "k8s_deployment_scale",
        "kubernetes.deployment.scale",
        { context: K8S_CONTEXT, namespace: "web" },
        "namespace:web",
      ],
      [
        "k8s_pod_delete",
        "kubernetes.pod.delete",
        { context: K8S_CONTEXT, namespace: "web" },
        "namespace:web",
      ],
      [
        "k8s_rollout_restart",
        "kubernetes.rollout.restart",
        { context: K8S_CONTEXT, namespace: "web" },
        "namespace:web",
      ],
      [
        "k8s_manifest_apply",
        "kubernetes.manifest.apply",
        // A manifest the namespaced-kind scanner accepts, with its real hash: refuseBefore would
        // otherwise refuse it before the scope check this case is about.
        {
          context: K8S_CONTEXT,
          namespace: "shop",
          manifest: K8S_MANIFEST,
          planSha256: K8S_PLAN_SHA256,
          diffSha256: "a".repeat(64),
        },
        "namespace:shop",
      ],
    ],
  },
  launchdarkly: {
    register: registerLaunchdarklyTools,
    cases: [
      ["launchdarkly_flag_toggle", "launchdarkly.flag.toggle", LD_FLAG, LD_TARGET],
      [
        "launchdarkly_flag_rollout_set",
        "launchdarkly.flag.rollout.set",
        { ...LD_FLAG, weights: [{ variationId: "v1", percent: 100 }] },
        LD_TARGET,
      ],
    ],
  },
  linear: {
    register: registerLinearTools,
    cases: [
      ["linear_issue_create", "linear.issue.create", { teamId: "team-eng" }, "team:team-eng"],
      ["linear_issue_update", "linear.issue.update", { issueId: "ENG-7" }, "issue:ENG-7"],
      ["linear_comment_create", "linear.comment.create", { issueId: "ENG-7" }, "issue:ENG-7"],
      ["linear_issue_labels_add", "linear.issue.labels.add", { issueId: "ENG-7" }, "issue:ENG-7"],
      [
        "linear_issue_labels_remove",
        "linear.issue.labels.remove",
        { issueId: "ENG-7" },
        "issue:ENG-7",
      ],
    ],
  },
  looker: {
    register: registerLookerTools,
    cases: [
      [
        "looker_datagroup_trigger",
        "looker.datagroup.trigger",
        { datagroupId: "dg-1" },
        "resource:dg-1",
      ],
      [
        "looker_schedule_run_once",
        "looker.schedule.run_once",
        { scheduledPlanId: "sp-1" },
        "resource:sp-1",
      ],
    ],
  },
  mlflow: {
    register: registerMlflowTools,
    cases: [
      ["mlflow_model_promote", "mlflow.model.promote", { name: "churn" }, "model:churn"],
      [
        "mlflow_model_transition_stage",
        "mlflow.model.transition_stage",
        { name: "churn" },
        "model:churn",
      ],
    ],
  },
  "monte-carlo": {
    register: registerMonteCarloTools,
    cases: [
      [
        "montecarlo_incident_acknowledge",
        "montecarlo.incident.acknowledge",
        { incidentId: "inc-1" },
        "incident:inc-1",
      ],
      [
        "montecarlo_incident_resolve",
        "montecarlo.incident.resolve",
        { incidentId: "inc-1" },
        "incident:inc-1",
      ],
    ],
  },
  notion: {
    register: registerNotionTools,
    cases: [
      ["notion_page_create", "notion.page.create", { parentPageId: "page-1" }, "page:page-1"],
      ["notion_kb_append", "notion.knowledge.write", { databaseId: "db-1" }, "database:db-1"],
      ["notion_page_update", "notion.page.update", { pageId: "page-2" }, "page:page-2"],
      ["notion_block_append", "notion.block.append", { parentBlockId: "block-1" }, "block:block-1"],
      ["notion_comment_create", "notion.comment.create", { pageId: "page-2" }, "page:page-2"],
    ],
  },
  obsidian: {
    register: registerObsidianTools,
    cases: [
      ["obsidian_append_to_daily_note", "obsidian.note.append", { vault_id: "work" }, "vault:work"],
    ],
  },
  onedrive: {
    register: registerOnedriveTools,
    cases: [
      ["onedrive_item_move", "onedrive.item.move", { itemId: "item-1" }, "item:item-1"],
      ["onedrive_item_delete", "onedrive.item.delete", { itemId: "item-1" }, "item:item-1"],
    ],
  },
  outlook: {
    register: registerOutlookTools,
    cases: [
      ["outlook_mail_send", "outlook.mail.send", MAIL_TO, "recipient:ada@example.com"],
      // Pinned as they are: a calendar event is scoped by its subject on create and by its
      // event id on delete, both under the `calendar` kind.
      [
        "outlook_draft_create",
        "outlook.draft.create",
        { to: "ana@example.com" },
        "recipient:ana@example.com",
      ],
      [
        "outlook_calendar_create",
        "outlook.calendar.create",
        { subject: "Standup" },
        "calendar:Standup",
      ],
      [
        "outlook_calendar_delete",
        "outlook.calendar.delete",
        { eventId: "evt-1" },
        "calendar:evt-1",
      ],
    ],
  },
  pagerduty: {
    register: registerPagerdutyTools,
    cases: [
      [
        "pd_incident_acknowledge",
        "pagerduty.incident.acknowledge",
        { incidentId: "P1" },
        "incident:P1",
      ],
      ["pd_incident_resolve", "pagerduty.incident.resolve", { incidentId: "P1" }, "incident:P1"],
      [
        "pd_incident_escalate",
        "pagerduty.incident.escalate",
        { incidentId: "P1", escalationLevel: 2 },
        "incident:P1",
      ],
    ],
  },
  powerbi: {
    register: registerPowerBiTools,
    cases: [
      ["powerbi_dataset_refresh", "powerbi.dataset.refresh", { groupId: "ws-1" }, "workspace:ws-1"],
      ["powerbi_dataset_refresh", "powerbi.dataset.refresh", {}, "workspace:my-workspace"],
      [
        "powerbi_dataflow_refresh",
        "powerbi.dataflow.refresh",
        { groupId: "ws-1" },
        "workspace:ws-1",
      ],
    ],
  },
  protonmail: {
    register: (server: never) => registerProtonmailTools(server, UNREACHABLE, UNREACHABLE),
    cases: [["protonmail_mail_send", "protonmail.mail.send", MAIL_TO, "recipient:ada@example.com"]],
  },
  slack: {
    register: registerSlackTools,
    cases: [
      ["slack_chat_post", "slack.chat.post", { channel: "C123" }, "channel:C123"],
      [
        "slack_views_open",
        "slack.views.open",
        { trigger_id: "T1", view: { type: "modal" } },
        "view:modal",
      ],
      ["slack_message_post", "slack.message.post", { channel: "C123" }, "channel:C123"],
      ["slack_message_post_dm", "slack.message.post", { user_ids: "U123" }, "user:U123"],
    ],
  },
  semgrep: {
    register: registerSemgrepTools,
    // A leading-zero string, because the scope target is the normalized id (102, not "00102").
    cases: [
      [
        "semgrep_finding_triage",
        "semgrep.finding.triage",
        { findingId: "00102", state: "reviewing" },
        "finding:102",
      ],
    ],
  },
  snowflake: {
    register: registerSnowflakeTools,
    cases: [
      [
        "snowflake_comment_set",
        "snowflake.comment.set",
        { object: "ANALYTICS.PUBLIC.ORDERS" },
        "object:ANALYTICS.PUBLIC.ORDERS",
      ],
      [
        "snowflake_tag_set",
        "snowflake.tag.set",
        { object: "ANALYTICS.PUBLIC.ORDERS" },
        "object:ANALYTICS.PUBLIC.ORDERS",
      ],
    ],
  },
  sonarqube: {
    register: registerSonarqubeTools,
    // `fixtureFor` would pick the first enum value: REVIEWED is invalid without a resolution, so the
    // hotspot fixture names both.
    cases: [
      [
        "sonarqube_issue_transition",
        "sonarqube.issue.transition",
        { issueKey: "AX1", transition: "accept" },
        "issue:AX1",
      ],
      [
        "sonarqube_hotspot_review",
        "sonarqube.hotspot.change_status",
        { hotspotKey: "HS1", status: "REVIEWED", resolution: "SAFE" },
        "hotspot:HS1",
      ],
    ],
  },
  split: {
    register: registerSplitTools,
    cases: [
      ["split_kill", "split.flag.kill", SPLIT_FLAG, SPLIT_TARGET],
      ["split_restore", "split.flag.restore", SPLIT_FLAG, SPLIT_TARGET],
    ],
  },
  vantage: {
    register: registerVantageTools,
    cases: [
      [
        "vantage_budget_create",
        "vantage.budget.create",
        {
          name: "contract",
          workspaceToken: "wrkspc_z",
          periods: [{ startDate: "2027-01-01", amount: 1 }],
        },
        "workspace:wrkspc_z",
      ],
      [
        "vantage_budget_update",
        "vantage.budget.update",
        { budgetToken: "bdgt_z", name: "contract" },
        "budget:bdgt_z",
      ],
      [
        "vantage_budget_delete",
        "vantage.budget.delete",
        { budgetToken: "bdgt_z" },
        "budget:bdgt_z",
      ],
    ],
  },
  unleash: {
    register: registerUnleashTools,
    cases: [
      [
        "unleash_feature_toggle",
        "unleash.feature.toggle",
        { projectId: "proj-x", environment: "env-y", featureName: "flag-z" },
        "flag:proj-x/env-y/flag-z",
      ],
    ],
  },
  bitrise: {
    register: registerBitriseTools,
    cases: [["bitrise_build_trigger", "bitrise.build.trigger", { appSlug: "app-z" }, "app:app-z"]],
  },
  codemagic: {
    register: registerCodemagicTools,
    cases: [
      ["codemagic_build_trigger", "codemagic.build.trigger", { appId: "app_z" }, "app:app_z"],
    ],
  },
  firebase: {
    register: registerFirebaseTools,
    cases: [
      [
        "firebase_app_distribution_distribute",
        "firebase.release.distribute",
        // A recipient: with none the tool's refuseBefore refuses ahead of scope.
        { appId: "1:123:android:zz", groupAliases: ["qa"] },
        "app:1:123:android:zz",
      ],
    ],
  },
  netlify: {
    register: registerNetlifyTools,
    cases: [
      [
        "netlify_build_trigger",
        "netlify.build.trigger",
        { siteId: "site-z", production: true },
        "site:site-z",
      ],
    ],
  },
  testflight: {
    register: registerTestflightTools,
    cases: [
      [
        "testflight_build_distribute",
        "testflight.build.distribute",
        { appId: "app-z" },
        "app:app-z",
      ],
    ],
  },
  vercel: {
    register: registerVercelTools,
    cases: [
      [
        "vercel_deployment_redeploy",
        "vercel.deployment.redeploy",
        { deploymentId: "dpl_z" },
        "deployment:dpl_z",
      ],
      [
        "vercel_deployment_promote",
        "vercel.deployment.promote",
        { projectId: "prj_z" },
        "project:prj_z",
      ],
    ],
  },
  tableau: {
    register: registerTableauTools,
    cases: [
      ["tableau_workbook_refresh", "tableau.workbook.refresh", { id: "wb-1" }, "resource:wb-1"],
      ["tableau_datasource_refresh", "tableau.datasource.refresh", { id: "ds-1" }, "resource:ds-1"],
    ],
  },
  teams: {
    register: registerTeamsTools,
    cases: [
      [
        "teams_message_post",
        "teams.message.post",
        { teamId: "T1", channelId: "C1" },
        "channel:T1/C1",
      ],
      ["teams_chat_post", "teams.chat.post", { conversationId: "conv-1" }, "chat:conv-1"],
      ["teams_message_post_chat", "teams.message.postChat", { chatId: "chat-1" }, "chat:chat-1"],
    ],
  },
};

/** The variable docs/configuration.md names for a connector: `NIMBUS_MCP_<SERVICE>_WRITE_SCOPE`. */
function scopeEnvOf(id: string): string {
  return `NIMBUS_MCP_${id.toUpperCase().replaceAll("-", "_")}_WRITE_SCOPE`;
}

/** Whether any of a connector's source files registers a write tool — the consent audit's scan. */
function registersWrites(id: string): boolean {
  const src = join(ROOT, "connectors", id, "src");
  return readdirSync(src)
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
    .some((f) => registersWriteTool(readFileSync(join(src, f), "utf8")));
}

/** Obsidian resolves its vaults while registering, so it cannot register without the variable. */
const REGISTRATION_ENV = {
  OBSIDIAN_VAULT_PATHS_JSON: JSON.stringify([join(tmpdir(), "nimbus-write-scope-no-vault")]),
  // gmail_thread_archive registers only for a token holding gmail.modify, and the google-calendar
  // writes only for one holding the calendar scope.
  GOOGLE_OAUTH_SCOPES:
    "https://www.googleapis.com/auth/gmail.modify https://www.googleapis.com/auth/calendar",
};

/**
 * Read at CALL time by a tool's `refuseBefore`: Firebase refuses an app outside FIREBASE_APP_IDS
 * before scope, so the census configures the app it calls (otherwise every row reads that refusal).
 * Kubecost's create is scoped to the host of KUBECOST_URL, which its `scopeTargetOf` reads.
 */
const CALL_ENV = {
  FIREBASE_APP_IDS: "1:123:android:zz",
  KUBECOST_URL: "http://kubecost.test:9090",
};

/** Register `id` in standalone mode under `scope`, for a client that does or does not elicit. */
async function standalone(
  id: string,
  scope: string,
  elicitation: boolean,
): Promise<StandaloneCapture> {
  const connector = WRITES[id];
  if (connector === undefined) throw new Error(`no write table for ${id}`);
  let capture: StandaloneCapture | undefined;
  await withEnv(
    {
      ...REGISTRATION_ENV,
      [scopeEnvOf(id)]: scope,
      NIMBUS_MCP_AUDIT_LOG: undefined,
      NIMBUS_MCP_WRITE_BUDGET: undefined,
    },
    () => {
      capture = captureStandaloneTools(connector.register, {
        elicitation,
        answer: { action: "decline" },
      });
    },
  );
  if (capture === undefined) throw new Error(`${id} did not register`);
  return capture;
}

/**
 * Call one write tool with every request and subprocess refused, and return its JSON answer
 * alongside how many it attempted.
 */
async function callUnplugged(
  capture: StandaloneCapture,
  tool: string,
  args: Record<string, unknown>,
): Promise<{ answer: unknown; requests: number }> {
  const http = stubFetch(() => undefined);
  const spawn = stubSpawn();
  try {
    let answer: unknown;
    await withEnv(CALL_ENV, async () => {
      answer = await capture.tools.callJson(tool, args);
    });
    return { answer, requests: http.calls.length + spawn.calls.length };
  } finally {
    spawn.restore();
    http.restore();
  }
}

/** `args` completed by `fixtureFor` into arguments the tool's own schema accepts. */
function completeArgs(
  capture: StandaloneCapture,
  tool: string,
  args: Record<string, unknown>,
): Record<string, unknown> {
  const full = fixtureFor(capture.tools.get(tool).schema as ParsableSchema, args);
  if (full === undefined)
    throw new Error(`no arguments satisfy ${tool}'s schema from ${JSON.stringify(args)}`);
  return full;
}

beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("standalone");
});

afterEach(() => {
  resetConnectorModeForTests();
});

describe("standalone write scope", () => {
  it("lists exactly the connectors that register a write tool", () => {
    const fromTree = connectorDirs(ROOT).filter(registersWrites);
    // A guard against a vacuous pass: the scan must find the write-capable connectors at all.
    expect(fromTree.length).toBeGreaterThan(30);
    expect(Object.keys(WRITES).sort((a, b) => a.localeCompare(b))).toEqual(fromTree);
  });

  for (const [id, { cases }] of Object.entries(WRITES)) {
    const env = scopeEnvOf(id);
    const firstTarget = cases[0]?.[3] ?? "";

    describe(id, () => {
      it("offers its write tools only to a client that can ask a human", async () => {
        const reads = (await standalone(id, firstTarget, false)).tools.names();
        const all = (await standalone(id, firstTarget, true)).tools.names();
        const writes = all.filter((name) => !reads.includes(name));
        expect(writes).toEqual(
          [...new Set(cases.map(([tool]) => tool))].sort((a, b) => a.localeCompare(b)),
        );
      });

      for (const [tool, mutates, given, target] of cases) {
        const alwaysRefused = ALWAYS_REFUSED[tool];
        if (alwaysRefused !== undefined) {
          // Refused on every door before scope, budget or prompt: no consent can lift it.
          it(`${tool} is refused inside and outside ${target} alike, asking and sending nothing`, async () => {
            for (const scope of [target, `${target.slice(0, target.indexOf(":"))}:other`]) {
              const capture = await standalone(id, scope, true);
              const { answer, requests } = await callUnplugged(
                capture,
                tool,
                completeArgs(capture, tool, given),
              );
              expect(answer).toEqual({ ok: false, error: alwaysRefused });
              expect(capture.prompts).toEqual([]);
              expect(requests).toBe(0);
            }
          });
          continue;
        }
        describe(`${tool} ${JSON.stringify(given)}`, () => {
          it(`refuses outside ${target}, before asking or sending anything`, async () => {
            const kind = target.slice(0, target.indexOf(":"));
            const capture = await standalone(
              id,
              `${kind}:not-${target.slice(kind.length + 1)}`,
              true,
            );
            const { answer, requests } = await callUnplugged(
              capture,
              tool,
              completeArgs(capture, tool, given),
            );
            expect(answer).toEqual({
              ok: false,
              error: `out of scope: ${target} is not in ${env}`,
            });
            expect(capture.prompts).toEqual([]);
            expect(requests).toBe(0);
          });

          it(`asks a human about ${mutates} inside ${target}, and a refusal sends nothing`, async () => {
            const capture = await standalone(id, target, true);
            const { answer, requests } = await callUnplugged(
              capture,
              tool,
              completeArgs(capture, tool, given),
            );
            expect(answer).toEqual({
              ok: false,
              error: "not approved: the operation was declined, cancelled, or timed out",
            });
            expect(capture.prompts.map((p) => p.split("\n")[0])).toEqual([
              `Nimbus is about to perform ${mutates} with:`,
            ]);
            expect(requests).toBe(0);
          });
        });
      }
    });
  }
});
