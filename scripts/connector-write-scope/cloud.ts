/** Cloud, cluster and deploy connectors. */

import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerArgocdTools } from "../../connectors/argocd/src/server.ts";
import { registerAwsTools } from "../../connectors/aws/src/tools.ts";
import { registerAzureTools } from "../../connectors/azure/src/tools.ts";
import { registerFirebaseTools } from "../../connectors/firebase/src/tools.ts";
import { registerFluxTools } from "../../connectors/flux/src/server.ts";
import { registerGcpTools } from "../../connectors/gcp/src/tools.ts";
import { registerIacTools } from "../../connectors/iac/src/tools.ts";
import { registerKubernetesTools } from "../../connectors/kubernetes/src/tools.ts";
import { registerNetlifyTools } from "../../connectors/netlify/src/tools.ts";
import { registerVercelTools } from "../../connectors/vercel/src/tools.ts";
import { SYSTEM_TMPDIR_ENV } from "../test-environment.ts";
import type { ConnectorWrites, WriteCase } from "./write-case.ts";

const GCP_RECOMMENDATION =
  "projects/acme-prod/locations/global/recommenders/google.compute.IdleResourceRecommender/recommendations/r1";

/** Azure: an ARM scope and an Advisor recommendation's ARM id, which no generic string satisfies. */
const AZURE_SUBSCRIPTION = "00000000-0000-0000-0000-000000000000";
const AZURE_SCOPE = `/subscriptions/${AZURE_SUBSCRIPTION}`;

const AZURE_RECOMMENDATION = `${AZURE_SCOPE}/resourceGroups/rg/providers/Microsoft.Compute/virtualMachines/vm/providers/Microsoft.Advisor/recommendations/r1`;

/**
 * iac: an absolute plan path, and a change set made for exactly `IAC_TEMPLATE`. The path is named,
 * never written, so it sits under the directory that keeps the test titles stable.
 */
const IAC_PLAN_DIR = join(
  process.env[SYSTEM_TMPDIR_ENV] ?? tmpdir(),
  "nimbus-write-scope",
  "plan-id",
);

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

export const CLOUD_WRITES: ConnectorWrites = {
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
        { subscriptionId: AZURE_SUBSCRIPTION, resourceGroup: "rg-prod" },
        "resource_group:rg-prod",
      ],
      [
        "azure_app_service_restart",
        "azure.app_service.restart",
        { subscriptionId: AZURE_SUBSCRIPTION, resourceGroup: "rg-prod" },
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
};
