/**
 * AWS Cost Explorer (`aws ce`) replies in the cost kit's shapes. Pure functions over the parsed CLI
 * output, written from the API reference
 * (https://docs.aws.amazon.com/aws-cost-management/latest/APIReference/API_GetCostAndUsage.html);
 * the reply shapes are UNVERIFIED against a live account.
 */
import { isRecord } from "../../../shared/cli-json-kit.ts";
import {
  type CostGroup,
  type CostListPage,
  type CostRow,
  currencyOrNull,
  strictNumber,
  textOrNull,
  utcDay,
} from "../../../shared/cost-kit.ts";

/** The `--metrics` values one cost read may ask for. */
export const CE_METRICS = [
  "UnblendedCost",
  "AmortizedCost",
  "BlendedCost",
  "NetUnblendedCost",
  "NetAmortizedCost",
  "UsageQuantity",
  "NormalizedUsageAmount",
] as const;

/**
 * The metrics that measure usage, not money: their unit (`Hrs`, `GB`, `N/A`) is never a currency,
 * even when it is three letters.
 */
const USAGE_METRICS: ReadonlySet<string> = new Set(["UsageQuantity", "NormalizedUsageAmount"]);

/** One `--group-by` entry. */
export interface CeGroupBy {
  readonly type: "DIMENSION" | "TAG" | "COST_CATEGORY";
  readonly key: string;
}

/** The cost-row group name of a grouping: a dimension's key, `tag:<key>` or `cost_category:<key>`. */
export function ceGroupName(g: CeGroupBy): string {
  if (g.type === "TAG") return `tag:${g.key}`;
  if (g.type === "COST_CATEGORY") return `cost_category:${g.key}`;
  return g.key;
}

/**
 * The value of one group key. A TAG or COST_CATEGORY key comes back as `<key>$<value>`: the value is
 * everything after the FIRST `$` (a value may hold `$`), and an empty value is untagged (`null`).
 */
function groupValue(g: CeGroupBy, raw: string): string | null {
  if (g.type === "DIMENSION") return raw;
  const at = raw.indexOf("$");
  const value = at === -1 ? raw : raw.slice(at + 1);
  return value === "" ? null : value;
}

/** One metric value as a row's amount, currency and (for a non-currency unit) unit. */
function metricOf(
  metrics: unknown,
  metric: string,
): { amount: number; currency: string | null; unit: string | null } | null {
  const m = isRecord(metrics) ? metrics[metric] : undefined;
  if (!isRecord(m)) return null;
  const amount = strictNumber(m["Amount"]);
  if (amount === null) return null;
  const unit = textOrNull(m["Unit"]);
  const currency = USAGE_METRICS.has(metric) ? null : currencyOrNull(unit);
  return { amount, currency, unit: currency === null ? unit : null };
}

function rowOf(
  date: string,
  attributes: Record<string, string>,
  value: { amount: number; currency: string | null; unit: string | null },
  groups: CostGroup[],
): CostRow {
  return {
    date,
    amount: value.amount,
    currency: value.currency,
    groups,
    attributes: value.unit === null ? attributes : { ...attributes, unit: value.unit },
  };
}

/**
 * The rows of one `aws ce get-cost-and-usage` page: one per period and group, in the grouping order
 * (or one per period, from `Total`, when there is no group-by). A period whose start does not parse,
 * a group whose keys do not match the grouping, or an amount that is not a finite number is skipped
 * and counted, never read as 0.
 */
export function ceCostRows(
  reply: unknown,
  metric: string,
  groupBy: readonly CeGroupBy[],
): CostListPage<CostRow> {
  if (!isRecord(reply) || !Array.isArray(reply["ResultsByTime"])) {
    throw new Error("unexpected reply from aws ce get-cost-and-usage");
  }
  const items: CostRow[] = [];
  let skipped = 0;
  for (const period of reply["ResultsByTime"]) {
    for (const row of periodRows(period, metric, groupBy)) {
      if (row === null) skipped += 1;
      else items.push(row);
    }
  }
  return { items, nextCursor: textOrNull(reply["NextPageToken"]), skipped };
}

/** The rows of one period, in order, with null for each entry that cannot be read. */
function periodRows(p: unknown, metric: string, groupBy: readonly CeGroupBy[]): (CostRow | null)[] {
  const time = isRecord(p) && isRecord(p["TimePeriod"]) ? p["TimePeriod"] : undefined;
  const date = utcDay(time?.["Start"]);
  if (!isRecord(p) || date === null) return [null];
  const attributes: Record<string, string> = { estimated: String(p["Estimated"] === true) };
  const end = textOrNull(time?.["End"]);
  if (end !== null) attributes["end"] = end;
  if (groupBy.length === 0) {
    const value = metricOf(p["Total"], metric);
    return [value === null ? null : rowOf(date, attributes, value, [])];
  }
  const groups = Array.isArray(p["Groups"]) ? p["Groups"] : [];
  return groups.map((g: unknown) => groupRow(g, date, attributes, metric, groupBy));
}

/** One group of a period, or null when its keys do not match the grouping or it has no amount. */
function groupRow(
  g: unknown,
  date: string,
  attributes: Record<string, string>,
  metric: string,
  groupBy: readonly CeGroupBy[],
): CostRow | null {
  const keys = isRecord(g) ? g["Keys"] : undefined;
  const value = isRecord(g) ? metricOf(g["Metrics"], metric) : null;
  if (
    !Array.isArray(keys) ||
    keys.length !== groupBy.length ||
    !keys.every((k) => typeof k === "string") ||
    value === null
  ) {
    return null;
  }
  const groups = groupBy.map((gb, i) => ({
    name: ceGroupName(gb),
    value: groupValue(gb, keys[i] as string),
  }));
  return rowOf(date, attributes, value, groups);
}

/** One cost anomaly (`get-anomalies`), its numbers read strictly: one that is not a number is null. */
export interface CeAnomaly {
  readonly id: string;
  readonly startDate: string | null;
  readonly endDate: string | null;
  readonly monitorArn: string | null;
  readonly dimensionValue: string | null;
  readonly feedback: string | null;
  readonly score: { readonly max: number | null; readonly current: number | null };
  readonly impact: {
    readonly total: number | null;
    readonly actual: number | null;
    readonly expected: number | null;
    readonly percentage: number | null;
    readonly max: number | null;
  };
  readonly rootCauses: readonly {
    readonly service: string | null;
    readonly region: string | null;
    readonly linkedAccount: string | null;
    readonly usageType: string | null;
    readonly contribution: number | null;
  }[];
}

/** One anomaly monitor (`get-anomaly-monitors`). */
export interface CeMonitor {
  readonly arn: string;
  readonly name: string | null;
  readonly type: string | null;
  readonly dimension: string | null;
  /** The monitor's specification expression, as AWS returned it, or null. */
  readonly specification: unknown;
  readonly createdAt: string | null;
  readonly lastEvaluatedAt: string | null;
}

/** One anomaly subscription (`get-anomaly-subscriptions`). */
export interface CeSubscription {
  readonly arn: string;
  readonly name: string | null;
  readonly frequency: string | null;
  readonly monitorArns: readonly string[];
  readonly subscribers: readonly {
    readonly address: string;
    readonly type: string | null;
    readonly status: string | null;
  }[];
  /** The threshold expression, as AWS returned it, or null. */
  readonly thresholdExpression: unknown;
}

const record = (v: unknown): Record<string, unknown> => (isRecord(v) ? v : {});

/** A JSON number (Cost Explorer's anomaly fields are numbers, not strings), else null. */
function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

export function ceAnomaly(raw: unknown): CeAnomaly | null {
  const r = record(raw);
  const id = textOrNull(r["AnomalyId"]);
  if (id === null) return null;
  const score = record(r["AnomalyScore"]);
  const impact = record(r["Impact"]);
  return {
    id,
    startDate: textOrNull(r["AnomalyStartDate"]),
    endDate: textOrNull(r["AnomalyEndDate"]),
    monitorArn: textOrNull(r["MonitorArn"]),
    dimensionValue: textOrNull(r["DimensionValue"]),
    feedback: textOrNull(r["Feedback"]),
    score: { max: num(score["MaxScore"]), current: num(score["CurrentScore"]) },
    impact: {
      total: num(impact["TotalImpact"]),
      actual: num(impact["TotalActualSpend"]),
      expected: num(impact["TotalExpectedSpend"]),
      percentage: num(impact["TotalImpactPercentage"]),
      max: num(impact["MaxImpact"]),
    },
    rootCauses: (Array.isArray(r["RootCauses"]) ? r["RootCauses"] : []).map((c) => {
      const cause = record(c);
      return {
        service: textOrNull(cause["Service"]),
        region: textOrNull(cause["Region"]),
        linkedAccount: textOrNull(cause["LinkedAccount"]),
        usageType: textOrNull(cause["UsageType"]),
        contribution: num(record(cause["Impact"])["Contribution"]),
      };
    }),
  };
}

export function ceMonitor(raw: unknown): CeMonitor | null {
  const r = record(raw);
  const arn = textOrNull(r["MonitorArn"]);
  if (arn === null) return null;
  return {
    arn,
    name: textOrNull(r["MonitorName"]),
    type: textOrNull(r["MonitorType"]),
    dimension: textOrNull(r["MonitorDimension"]),
    specification: isRecord(r["MonitorSpecification"]) ? r["MonitorSpecification"] : null,
    createdAt: textOrNull(r["CreationDate"]),
    lastEvaluatedAt: textOrNull(r["LastEvaluatedDate"]),
  };
}

export function ceSubscription(raw: unknown): CeSubscription | null {
  const r = record(raw);
  const arn = textOrNull(r["SubscriptionArn"]);
  if (arn === null) return null;
  const subscribers = (Array.isArray(r["Subscribers"]) ? r["Subscribers"] : []).flatMap((s) => {
    const sub = record(s);
    const address = textOrNull(sub["Address"]);
    return address === null
      ? []
      : [{ address, type: textOrNull(sub["Type"]), status: textOrNull(sub["Status"]) }];
  });
  return {
    arn,
    name: textOrNull(r["SubscriptionName"]),
    frequency: textOrNull(r["Frequency"]),
    monitorArns: (Array.isArray(r["MonitorArnList"]) ? r["MonitorArnList"] : []).filter(
      (a): a is string => typeof a === "string",
    ),
    subscribers,
    thresholdExpression: isRecord(r["ThresholdExpression"]) ? r["ThresholdExpression"] : null,
  };
}

/**
 * One page of an auto-paginated `aws` list (the CLI's `--max-items` / `--starting-token`, whose next
 * token it prints as `NextToken`): the records `read` accepts, and a count of the rest. `command` is
 * the subcommand as an error names it, e.g. `ce get-anomalies`.
 */
export function cliPage<T>(
  reply: unknown,
  key: string,
  read: (raw: unknown) => T | null,
  command: string,
  tokenKey: string,
): CostListPage<T> {
  const list = isRecord(reply) ? reply[key] : undefined;
  if (!isRecord(reply) || !Array.isArray(list)) {
    throw new Error(`unexpected reply from aws ${command}`);
  }
  const items: T[] = [];
  let skipped = 0;
  for (const raw of list) {
    const item = read(raw);
    if (item === null) skipped += 1;
    else items.push(item);
  }
  return { items, nextCursor: textOrNull(reply[tokenKey]), skipped };
}

/** One cost-allocation tag key (`list-cost-allocation-tags`). */
export interface CeCostAllocationTag {
  readonly key: string;
  readonly type: string | null;
  readonly status: string | null;
  readonly lastUpdatedDate: string | null;
  readonly lastUsedDate: string | null;
}

export function ceCostAllocationTag(raw: unknown): CeCostAllocationTag | null {
  const r = record(raw);
  const key = textOrNull(r["TagKey"]);
  if (key === null) return null;
  return {
    key,
    type: textOrNull(r["Type"]),
    status: textOrNull(r["Status"]),
    lastUpdatedDate: textOrNull(r["LastUpdatedDate"]),
    lastUsedDate: textOrNull(r["LastUsedDate"]),
  };
}

/** An AWS-managed monitor's dimension. */
export const MONITOR_DIMENSIONS = ["SERVICE", "LINKED_ACCOUNT", "TAG", "COST_CATEGORY"] as const;
export type MonitorDimension = (typeof MONITOR_DIMENSIONS)[number];

/**
 * The `--anomaly-monitor` document: an AWS-managed (DIMENSIONAL) monitor over a dimension (a tag or
 * cost-category monitor names its key), or a CUSTOM monitor over up to 10 linked accounts.
 */
export function monitorDocument(input: {
  readonly name: string;
  readonly dimension?: MonitorDimension | undefined;
  readonly key?: string | undefined;
  readonly linkedAccounts?: readonly string[] | undefined;
}): Record<string, unknown> {
  if ((input.dimension === undefined) === (input.linkedAccounts === undefined)) {
    throw new Error("give exactly one of dimension or linkedAccounts");
  }
  if (input.linkedAccounts !== undefined) {
    if (input.key !== undefined) throw new Error("a linked-account monitor takes no key");
    return {
      MonitorName: input.name,
      MonitorType: "CUSTOM",
      MonitorSpecification: {
        Dimensions: { Key: "LINKED_ACCOUNT", Values: [...input.linkedAccounts] },
      },
    };
  }
  const doc: Record<string, unknown> = {
    MonitorName: input.name,
    MonitorType: "DIMENSIONAL",
    MonitorDimension: input.dimension,
  };
  const keyed = input.dimension === "TAG" || input.dimension === "COST_CATEGORY";
  if (keyed && input.key === undefined) {
    throw new Error(`a ${String(input.dimension)} monitor needs a key`);
  }
  if (!keyed && input.key !== undefined) {
    throw new Error(`a ${String(input.dimension)} monitor takes no key`);
  }
  if (input.dimension === "TAG") doc["MonitorSpecification"] = { Tags: { Key: input.key } };
  if (input.dimension === "COST_CATEGORY") {
    doc["MonitorSpecification"] = { CostCategories: { Key: input.key } };
  }
  return doc;
}

function impactAtLeast(key: string, value: number): Record<string, unknown> {
  return {
    Dimensions: { Key: key, MatchOptions: ["GREATER_THAN_OR_EQUAL"], Values: [String(value)] },
  };
}

/**
 * The `ThresholdExpression` of a subscription: alert when the anomaly's total impact is at least
 * `absolute` (in the account's currency) and/or at least `percent` of the expected spend.
 */
export function thresholdExpression(t: {
  readonly absolute?: number | undefined;
  readonly percent?: number | undefined;
}): Record<string, unknown> {
  const parts: Record<string, unknown>[] = [];
  if (t.absolute !== undefined)
    parts.push(impactAtLeast("ANOMALY_TOTAL_IMPACT_ABSOLUTE", t.absolute));
  if (t.percent !== undefined)
    parts.push(impactAtLeast("ANOMALY_TOTAL_IMPACT_PERCENTAGE", t.percent));
  if (parts.length === 0) throw new Error("give thresholdAbsolute or thresholdPercent");
  return parts.length === 1 ? (parts[0] as Record<string, unknown>) : { And: parts };
}

/**
 * Why these subscribers cannot receive this frequency, or undefined: AWS sends IMMEDIATE alerts to
 * an SNS topic and DAILY or WEEKLY summaries by email.
 */
export function subscriberProblem(
  frequency: string,
  emails: readonly string[] | undefined,
  snsTopicArn: string | undefined,
): string | undefined {
  if (emails !== undefined && snsTopicArn !== undefined) {
    return "give emails or snsTopicArn, not both";
  }
  if (frequency === "IMMEDIATE" && snsTopicArn === undefined) {
    return "IMMEDIATE alerts go to an SNS topic: give snsTopicArn";
  }
  if (frequency !== "IMMEDIATE" && emails === undefined) {
    return `${frequency} alerts go by email: give emails`;
  }
  return undefined;
}

/** The `Subscribers` list: email addresses, or one SNS topic. */
export function subscribersDocument(
  emails: readonly string[] | undefined,
  snsTopicArn: string | undefined,
): Record<string, unknown>[] {
  if (snsTopicArn !== undefined) return [{ Address: snsTopicArn, Type: "SNS" }];
  return (emails ?? []).map((address) => ({ Address: address, Type: "EMAIL" }));
}

/** The `--anomaly-subscription` document. */
export function subscriptionDocument(input: {
  readonly name: string;
  readonly monitorArns: readonly string[];
  readonly frequency: string;
  readonly emails?: readonly string[] | undefined;
  readonly snsTopicArn?: string | undefined;
  readonly thresholdAbsolute?: number | undefined;
  readonly thresholdPercent?: number | undefined;
}): Record<string, unknown> {
  return {
    SubscriptionName: input.name,
    MonitorArnList: [...input.monitorArns],
    Subscribers: subscribersDocument(input.emails, input.snsTopicArn),
    Frequency: input.frequency,
    ThresholdExpression: thresholdExpression({
      absolute: input.thresholdAbsolute,
      percent: input.thresholdPercent,
    }),
  };
}
