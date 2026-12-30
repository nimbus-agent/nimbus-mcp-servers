# Aws Connector

## What this is

First-party Nimbus MCP connector for AWS, driven through the `aws` CLI. It reads ECS services, Lambda
function configuration and EC2 instance state, and offers four owner-approved write tools: an ECS
service update, a Lambda invoke, and an EC2 instance stop and start. The reads double as the
before-state of the writes (`aws_ecs_service_get` for the update, `aws_ec2_instance_get` for a stop or
a start).

## Install

Bundled with Nimbus — no separate install required. The connector runs the `aws` CLI, which must be
installed and on `PATH`; with it missing, the tools fail with the spawn error.

## Quickstart

```bash
nimbus connector auth aws --aws-profile <name> --aws-region <region>
# or: --aws-access-key <id> --aws-secret-key <key> --aws-region <region>
nimbus ask "Summarize my recent activity in Aws"
```

The gateway injects credentials as environment variables at spawn time; the connector itself never
touches the vault. It requires none of them by name: the child `aws` process gets the connector's whole
environment, so the CLI finds its credentials, profile and region the way it always does. The
connector re-sets the four below to their trimmed values when they are set and non-empty.

| Variable | Required | Purpose |
| --- | --- | --- |
| `AWS_ACCESS_KEY_ID` | no | Passed through to the `aws` CLI. |
| `AWS_SECRET_ACCESS_KEY` | no | Passed through to the `aws` CLI. |
| `AWS_DEFAULT_REGION` | no | Passed through to the `aws` CLI. |
| `AWS_PROFILE` | no | Passed through to the `aws` CLI. |
| `NIMBUS_MCP_AWS_WRITE_SCOPE` | standalone writes only | The write allow-list; see [The writes](#the-writes). Unset means no write is authorised. |
| `AWS_ACCOUNT_ID` | no | The 12-digit account the budget tools name. Unset, it is read once from `aws sts get-caller-identity`. |

The reads run `aws <service> <subcommand> ... --output json`. A non-zero exit is reported as
`aws exited <code>:` followed by the first 500 characters of stderr. Every argument value a caller supplies is checked by the
`awsCliArg` schema from `shared/cli-json-kit.ts` before the CLI runs: it refuses an empty value, a
leading `-`, control characters, and a value `aws` would replace by reading a file or fetching a URL
(`file://`, `fileb://`, `http://`, `https://`, or the `@=` shorthand operator). An EC2 instance id (for the get tool) is
further limited to `i-` plus 8 to 17 lowercase hex digits, and a Lambda function to a name, partial ARN
or full ARN with an optional `:<version or alias>`.

Tools exposed:

| Tool | Purpose |
| --- | --- |
| `aws_ecs_service_list` | List the services of an ECS cluster (`aws ecs list-services --cluster <cluster>`). |
| `aws_ecs_service_get` | One ECS service (`cluster`, `service`; `aws ecs describe-services`): `serviceName`, `status`, `desiredCount`, `runningCount`, `taskDefinition`, `launchType`, absent fields omitted. A service the API reports under `failures`, or does not return, is `service not found`. |
| `aws_lambda_list` | First page of Lambda functions (`aws lambda list-functions`, no arguments), each through the allow-list below in AWS's own field names, plus `NextMarker` / `NextToken` when present. |
| `aws_lambda_get` | One function's configuration (`functionName`; `aws lambda get-function-configuration`). |
| `aws_ec2_instance_get` | One EC2 instance (`instanceId`; `aws ec2 describe-instances`): `instanceId`, `state`, `instanceType`, `launchTime`, `tags`, `iamProfileArn`. No instance in the reply, or `InvalidInstanceID.NotFound`, is `instance not found`. |
| `aws_ecs_service_update` (write) | Update an ECS service to a task definition (`cluster`, `service`, `taskDefinition`) with `--force-new-deployment`. Returns `{ok: true}`. |
| `aws_lambda_invoke` (write) | Invoke a function (`functionName`, optional `payloadJson`). Returns the function's response when it is JSON, else `{ok: true}`. |
| `aws_ec2_instance_stop` (write) | `aws ec2 stop-instances --instance-ids <instanceIds>`. Returns `{ok: true}`. |
| `aws_ec2_instance_start` (write) | `aws ec2 start-instances --instance-ids <instanceIds>`. Returns `{ok: true}`. |

The Lambda reads are an explicit allow-list: `functionName`, `functionArn`, `runtime`, `handler`, `role`,
`description`, `memorySize`, `timeout`, `codeSize`, `codeSha256`, `version`, `lastModified`,
`revisionId`, `packageType`, `architectures`, `state` and `lastUpdateStatus` (each with its reason and
reason code), `kmsKeyArn`, `tracingMode`, `ephemeralStorageSize`, `layers` (their ARNs) and
`environmentVariableNames` (sorted). Text fields are cut at 500 characters. Environment variable
**values**, `Environment.Error`, `ImageConfigResponse`, the code download URL and any field not listed
never reach the answer, and a reply that is not JSON is refused without being quoted. `aws_lambda_list`
returns the same fields under the AWS names (`FunctionName`, `Runtime`, `Layers: [{Arn}]`,
`EnvironmentVariableNames`, ...), because the gateway's invoke before-state reads them in that spelling.
`aws_lambda_get` uses `get-function-configuration` rather than `get-function` because the latter
carries a presigned URL to the deployment package.

### The writes

All four are registered through `createWriteToolRegistrar` (`shared/consent-kit.ts`). The two EC2 tools
once went through the read registrar, which offered them standalone with no consent prompt, scope check,
budget or audit record; they no longer do. `aws_lambda_invoke` declares `recoverable: false`, since an
invocation's side effects cannot be undone, and records the `functionName` as its audit pre-state; the
other three declare `recoverable: true` and capture none. Standalone, each needs owner consent and a target allowed by
`NIMBUS_MCP_AWS_WRITE_SCOPE`, a comma-separated list of `kind:value` terms matched exactly (no prefix
match; an empty or unset scope allows nothing, and an unknown kind fails at startup). The kinds are
`cluster`, `function`, `instance`, and for [the cost tools](#the-cost-tools) `budget`,
`anomaly-monitor`, `anomaly-subscription` and `cost-allocation-tag`.

| Write | Changes | Scope term |
| --- | --- | --- |
| `aws_ecs_service_update` | Points the service at the given task definition and forces a new deployment. | `cluster:<cluster>` |
| `aws_lambda_invoke` | Runs the function. `payloadJson` is written to a private temporary directory and handed to the CLI as a `file://` payload, never as an argument; the directory is removed however the call ends. | `function:<functionName>` |
| `aws_ec2_instance_stop` | Stops the instance(s). | `instance:<instanceIds>` |
| `aws_ec2_instance_start` | Starts the instance(s). | `instance:<instanceIds>` |

The scope value is compared with the argument exactly as given: a function by the same name or ARN
spelling, and `instanceIds` as the one string passed.

### The cost tools

Cost Explorer, Budgets, cost anomaly detection and Cost Optimization Hub, as eight reads and ten
writes. Spend comes back as the shared cost row and recommendations as the shared recommendation
(`shared/cost-kit.ts`), so an agent reads AWS spend the way it reads Vantage or Kubecost; a budget
comes back as the kit's budget shape. Each list returns `{items, nextCursor, skipped}`: pass
`nextCursor` back as `cursor` for the next page, and `skipped` counts vendor records too malformed to
return.

- Cost Explorer and Cost Optimization Hub are reached through `us-east-1` whatever the configured
  region, since that is where AWS serves them; their answers cover every region.
- **Cost Explorer charges for its API**: $0.01 per request, each page a request. `aws_cost_list` and
  the anomaly, monitor, subscription and cost-allocation-tag tools are Cost Explorer calls.
- Cost Optimization Hub answers only for an account that has opted in; otherwise
  `aws_cost_recommendation_list` says so rather than returning an empty list.
- A window is `sinceMs` / `untilMs` (epoch milliseconds), 30 days back by default; `aws_cost_list`
  takes up to 400 days and `aws_cost_anomaly_list` up to 90.
- Every structured value the CLI needs (a filter, a group-by, a budget, a monitor, a subscription, a
  tag list) is written to a private temporary directory and passed as a `file://` document, never
  built into an argument; the directory is removed however the call ends.

| Tool | Purpose |
| --- | --- |
| `aws_cost_list` | Spend over a window (`granularity` DAILY or MONTHLY, `metric`, up to two `groupBy` of a dimension, a tag key or a cost category, optional `services`): one cost row per period and group. A usage metric has no currency. |
| `aws_cost_anomaly_list` | The anomalies detected in a window (90 days at most), optionally for one `monitorArn` or by `feedback`. |
| `aws_cost_anomaly_monitor_list` | The anomaly monitors. |
| `aws_cost_anomaly_subscription_list` | The alert subscriptions, optionally for one `monitorArn`. |
| `aws_cost_recommendation_list` | Cost Optimization Hub recommendations, filtered by `actionTypes`, `resourceTypes`, `regions` or `accountIds`; the saving is monthly. |
| `aws_cost_allocation_tag_list` | The cost-allocation tag keys, by `status` and `type`. |
| `aws_budget_list` | The account's budgets, each with its limit and actual and forecast spend. |
| `aws_budget_get` | One budget by `name`; `budget not found` when there is none. |

| Write | Changes | Scope term |
| --- | --- | --- |
| `aws_budget_create` | A COST budget of `amount` in `currency` (required; never assumed) per `timeUnit`, with up to 5 alerts emailed at a percentage of the limit. | `budget:<name>` |
| `aws_budget_update` | The `amount` or `timeUnit` of a budget. The budget is read and sent back whole, since AWS replaces it; one with planned limits per period cannot have its amount set here. | `budget:<name>` |
| `aws_budget_delete` | Deletes the budget with its alerts. Not recoverable; the budget is recorded first. | `budget:<name>` |
| `aws_cost_anomaly_monitor_create` | An AWS-managed monitor over a dimension (a tag or cost-category one names its `key`), or a custom one over up to 10 linked accounts. Returns `monitorArn`. | `anomaly-monitor:<name>` |
| `aws_cost_anomaly_monitor_update` | Renames a monitor, all AWS lets change. | `anomaly-monitor:<monitorArn>` |
| `aws_cost_anomaly_monitor_delete` | Deletes a monitor. Not recoverable: a new one starts learning again. | `anomaly-monitor:<monitorArn>` |
| `aws_cost_anomaly_subscription_create` | Alerts on monitors at an absolute or percentage impact: IMMEDIATE to an SNS topic, DAILY or WEEKLY to email. Returns `subscriptionArn`. | `anomaly-subscription:<name>` |
| `aws_cost_anomaly_subscription_update` | Changes only the fields given, checked against the current subscription. | `anomaly-subscription:<subscriptionArn>` |
| `aws_cost_anomaly_subscription_delete` | Deletes a subscription. Not recoverable. | `anomaly-subscription:<subscriptionArn>` |
| `aws_cost_allocation_tag_update` | Activates or deactivates up to 20 tag keys. Shows in cost data from AWS's next refresh, up to 24 hours later, and never for past costs. | `cost-allocation-tag:<key>`, every key in the call |

A monitor or subscription does not have an ARN until it exists, so its create is scoped by the name
it is given, and every later change by the ARN the create returned: allowing one does not allow the
other. The budget tools name the account by `AWS_ACCOUNT_ID`, or by the account the credentials
belong to.

**Unverified against a live account.** The reply shapes these tools read are taken from AWS's API
reference and CLI documentation, not recorded from a real account; a field AWS spells or nests
differently in practice turns into a skipped record or an `unexpected reply` error, not a wrong
number.

## See also

- [Nimbus Connectors Overview](https://nimbus-agent.dev/user-guide/connectors/)
- [Nimbus Architecture Overview](https://nimbus-agent.dev/architecture-overview/)
- [HITL and Safety](https://nimbus-agent.dev/user-guide/hitl-and-safety/)

## License

AGPL-3.0
