/** Data, feature-flag, ML and cost-reporting connectors. */

import { registerBigeyeTools } from "../../connectors/bigeye/src/server.ts";
import { registerCloudhealthTools } from "../../connectors/cloudhealth/src/tools.ts";
import { registerCloudzeroTools } from "../../connectors/cloudzero/src/tools.ts";
import { registerDatadogTools } from "../../connectors/datadog/src/tools.ts";
import { registerFlagsmithTools } from "../../connectors/flagsmith/src/tools.ts";
import { registerFlexeraTools } from "../../connectors/flexera/src/tools.ts";
import { registerKubecostTools } from "../../connectors/kubecost/src/tools.ts";
import { registerLaunchdarklyTools } from "../../connectors/launchdarkly/src/tools.ts";
import { registerLookerTools } from "../../connectors/looker/src/server.ts";
import { registerMlflowTools } from "../../connectors/mlflow/src/server.ts";
import { registerMonteCarloTools } from "../../connectors/monte-carlo/src/server.ts";
import { registerPowerBiTools } from "../../connectors/powerbi/src/server.ts";
import { registerSnowflakeTools } from "../../connectors/snowflake/src/server.ts";
import { registerSplitTools } from "../../connectors/split/src/tools.ts";
import { registerTableauTools } from "../../connectors/tableau/src/server.ts";
import { registerUnleashTools } from "../../connectors/unleash/src/tools.ts";
import { registerVantageTools } from "../../connectors/vantage/src/tools.ts";
import type { ConnectorWrites } from "./write-case.ts";

/** Three distinct keys, so a scope built from the wrong two of them fails. */
const LD_FLAG = { projectKey: "proj-x", environmentKey: "env-y", flagKey: "flag-z" };

const LD_TARGET = "flag:proj-x/env-y/flag-z";

const SPLIT_FLAG = { workspaceId: "ws-x", environment: "env-y", splitName: "flag_z" };

const SPLIT_TARGET = "flag:ws-x/env-y/flag_z";

const CH_BUDGET = "crn:1:budget/00000000-0000-4000-8000-000000000001";

export const DATA_WRITES: ConnectorWrites = {
  bigeye: {
    register: registerBigeyeTools,
    cases: [
      ["bigeye_issue_acknowledge", "bigeye.issue.acknowledge", { issueId: "41" }, "issue:41"],
      ["bigeye_issue_resolve", "bigeye.issue.resolve", { issueId: "41" }, "issue:41"],
    ],
  },
  cloudhealth: {
    register: registerCloudhealthTools,
    cases: [
      [
        "cloudhealth_budget_create",
        "cloudhealth.budget.create",
        {
          cloud: "GCP",
          fiscalStart: "2027-01",
          entries: Array.from({ length: 12 }, (_, i) => ({
            month: `2027-${String(i + 1).padStart(2, "0")}`,
            amount: 1,
          })),
        },
        "cloud:GCP",
      ],
      [
        "cloudhealth_budget_update",
        "cloudhealth.budget.update",
        { budgetId: CH_BUDGET, name: "contract" },
        `budget:${CH_BUDGET}`,
      ],
      [
        "cloudhealth_budget_delete",
        "cloudhealth.budget.delete",
        { budgetId: CH_BUDGET },
        `budget:${CH_BUDGET}`,
      ],
      [
        "cloudhealth_cost_anomaly_feedback_update",
        "cloudhealth.anomaly.update",
        { anomalyId: "crn:7:cost-anomaly/customer=1|service=x" },
        "tenant:7",
      ],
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
  datadog: {
    register: registerDatadogTools,
    cases: [
      [
        "datadog_budget_create",
        "datadog.budget.create",
        { metric: "aws.cost.amortized", entries: [{ month: "2027-01", amount: 1 }] },
        "site:datadoghq.com",
      ],
      [
        "datadog_budget_update",
        "datadog.budget.update",
        { budgetId: "b_z", name: "contract" },
        "budget:b_z",
      ],
      ["datadog_budget_delete", "datadog.budget.delete", { budgetId: "b_z" }, "budget:b_z"],
    ],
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
  flexera: {
    register: registerFlexeraTools,
    cases: [
      [
        "flexera_budget_create",
        "flexera.budget.create",
        {
          dimensions: [],
          yearMonths: ["2027-01"],
          segments: [{ dimensionValues: [], budgetAmounts: [1] }],
        },
        "org:1105",
      ],
      [
        "flexera_budget_update",
        "flexera.budget.update",
        { budgetId: "bud-z", name: "contract" },
        "budget:bud-z",
      ],
      ["flexera_budget_delete", "flexera.budget.delete", { budgetId: "bud-z" }, "budget:bud-z"],
      [
        "flexera_recommendation_update",
        "flexera.recommendation.update",
        { recommendationId: "inc_vol-z", status: "active" },
        "recommendation:inc_vol-z",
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
  split: {
    register: registerSplitTools,
    cases: [
      ["split_kill", "split.flag.kill", SPLIT_FLAG, SPLIT_TARGET],
      ["split_restore", "split.flag.restore", SPLIT_FLAG, SPLIT_TARGET],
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
  tableau: {
    register: registerTableauTools,
    cases: [
      ["tableau_workbook_refresh", "tableau.workbook.refresh", { id: "wb-1" }, "resource:wb-1"],
      ["tableau_datasource_refresh", "tableau.datasource.refresh", { id: "ds-1" }, "resource:ds-1"],
    ],
  },
};
