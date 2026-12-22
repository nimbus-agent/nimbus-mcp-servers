import { type Recommendation, strictNumber, textOrNull } from "../../../shared/cost-kit.ts";
import { at, listOrEmpty } from "../../../shared/json-reply.ts";

export const ASSET_TYPES = ["AWS_EC2", "AWS_RDS", "AWS_EBS", "AWS_S3", "AZURE_VM"] as const;
export type AssetType = (typeof ASSET_TYPES)[number];

export const DURATIONS = [
  "LAST_7_DAYS",
  "LAST_14_DAYS",
  "LAST_30_DAYS",
  "LAST_60_DAYS",
  "PREV_MONTH",
  "LAST_4_WEEKS",
] as const;
export type Duration = (typeof DURATIONS)[number];

interface Asset {
  readonly provider: string;
  readonly service: string;
  readonly target: string;
  /** What the documentation lists for this type; the first is the default. */
  readonly durations: readonly [Duration, ...Duration[]];
  /** The GraphQL selection of `targetAsset`. Never `tags`: free text that names owners. */
  readonly asset: string;
  /** The GraphQL selection of `options`. */
  readonly option: string;
  readonly resource: string;
  /** Where the current size is on the asset, and the recommended one on an option. */
  readonly current: readonly string[];
  readonly recommended: readonly string[];
  readonly change: string;
  readonly basis: "list price" | "actual cost";
  readonly currentPrice: string;
  readonly projectedPrice: string;
  readonly saving: string;
}

const ACCOUNT = "account { ... on AwsAccount { accountId name } }";
const AWS_TYPE = "instanceType { ... on AWSInstanceType { name } }";
const AZURE_TYPE = "instanceType { ... on AzureInstanceType { name } }";

const RESIZE = {
  target: "system_avg",
  change: "resize",
  basis: "list price",
  currentPrice: "currentMonthlyPrice",
  projectedPrice: "projectedMonthlyPrice",
  saving: "projectedMonthlySavings",
} as const;

const INSTANCE = {
  ...RESIZE,
  current: ["instanceType", "name"],
  recommended: ["instanceType", "name"],
} as const;

/** What a volume is billed by besides its type: a resize often changes only these. */
const VOLUME_SIZE = "provisionedStorageInGB provisionedIOPS provisionedThroughput throughputUnit";

export const ASSETS: Readonly<Record<AssetType, Asset>> = {
  AWS_EC2: {
    ...INSTANCE,
    provider: "AWS",
    service: "EC2",
    durations: ["LAST_7_DAYS", "LAST_30_DAYS", "LAST_60_DAYS", "PREV_MONTH"],
    asset: `... on EC2Instance { id awsInstanceId name ${ACCOUNT} ${AWS_TYPE} }`,
    option: `... on EC2InstanceRecommendedOption { bestFit ${AWS_TYPE} }`,
    resource: "awsInstanceId",
  },
  AWS_RDS: {
    ...INSTANCE,
    provider: "AWS",
    service: "RDS",
    durations: ["LAST_7_DAYS", "LAST_30_DAYS", "LAST_60_DAYS", "PREV_MONTH"],
    asset: `... on RDSInstance { id awsInstanceId name ${ACCOUNT} ${AWS_TYPE} }`,
    option: `... on RDSInstanceRecommendedOption { bestFit ${AWS_TYPE} }`,
    resource: "awsInstanceId",
  },
  AWS_EBS: {
    ...RESIZE,
    provider: "AWS",
    service: "EBS",
    durations: ["LAST_7_DAYS", "LAST_14_DAYS", "LAST_30_DAYS"],
    asset: `... on EBSVolume { id volumeId name volumeType ${VOLUME_SIZE} ${ACCOUNT} }`,
    option: `... on EBSVolumeRecommendedOption { bestFit name ${VOLUME_SIZE} }`,
    resource: "volumeId",
    current: ["volumeType"],
    recommended: ["name"],
  },
  AWS_S3: {
    provider: "AWS",
    service: "S3",
    target: "system",
    durations: ["LAST_4_WEEKS"],
    asset: `... on S3Bucket { id name storageClass ${ACCOUNT} }`,
    option: "... on S3BucketRecommendedOption { bestFit storageClass }",
    resource: "name",
    current: ["storageClass"],
    recommended: ["storageClass"],
    change: "storage class",
    basis: "actual cost",
    currentPrice: "currentCost",
    projectedPrice: "projectedCost",
    saving: "projectedSavingsByCost",
  },
  AZURE_VM: {
    ...INSTANCE,
    provider: "Azure",
    service: "Virtual Machines",
    durations: ["LAST_7_DAYS", "LAST_14_DAYS", "LAST_30_DAYS"],
    asset: `... on AzureVmInstance { id azureInstanceId name subscription { ... on AzureSubscription { name } } ${AZURE_TYPE} }`,
    option: `... on AzureVmInstanceRecommendedOption { bestFit ${AZURE_TYPE} }`,
    resource: "azureInstanceId",
  },
};

export function recommendationQuery({
  asset,
  option,
  currentPrice,
  projectedPrice,
  saving,
}: Asset): string {
  return `query Rightsizing($requestInput: RightsizingRecommendationRequestInput!, $after: String, $first: Int, $sortRules: [SortRule!]) { rightsizingRecommendations(requestInput: $requestInput, after: $after, first: $first, sortRules: $sortRules) { edges { node { terminateRecommendation currentUtilizationStatus currentMetrics { metricName aggregation value status } options { ${option} } ${currentPrice} ${projectedPrice} ${saving} targetAsset { ${asset} } } } totalCount pageInfo { endCursor hasNextPage } } }`;
}

export interface CloudhealthRecommendation extends Recommendation {
  readonly resourceName: string | null;
  readonly accountName: string | null;
  readonly current: string | null;
  readonly recommended: string | null;
  readonly savingBasis: string;
  readonly currentMonthlyPrice: number | null;
  readonly projectedMonthlyPrice: number | null;
  readonly metrics: readonly {
    readonly name: string | null;
    readonly aggregation: string | null;
    readonly value: number | null;
    readonly status: string | null;
  }[];
}

/** The account a resource is in. For Azure, CloudHealth gives its own id, not the subscription's. */
function accountOf(target: unknown): { id: string | null; name: string | null } {
  const azureId = textOrNull(at(target, ["azureInstanceId"]));
  if (azureId === null) {
    return {
      id: textOrNull(at(target, ["account", "accountId"])),
      name: textOrNull(at(target, ["account", "name"])),
    };
  }
  return {
    id: /^\/subscriptions\/([0-9a-f-]{36})\//i.exec(azureId)?.[1] ?? null,
    name: textOrNull(at(target, ["subscription", "name"])),
  };
}

/** What a resource or an option is: its type at `path`, with a volume's size when there is one. */
function sizeOf(raw: unknown, path: readonly string[]): string | null {
  const type = textOrNull(at(raw, path));
  if (type === null) return null;
  const units = [
    ["provisionedStorageInGB", "GB"],
    ["provisionedIOPS", "IOPS"],
    ["provisionedThroughput", textOrNull(at(raw, ["throughputUnit"])) ?? "throughput"],
  ] as const;
  const sizes = units.flatMap(([key, unit]) => {
    const amount = strictNumber(at(raw, [key]));
    return amount === null ? [] : [`${String(amount)} ${unit}`];
  });
  return [type, ...sizes].join(" ");
}

function describe(terminate: boolean, current: string | null, recommended: string | null): string {
  const from = current ?? "unknown";
  if (terminate) return `terminate ${from}`;
  return recommended === null ? `${from}: no best-fit option` : `${from} to ${recommended}`;
}

/** A rightsizing node as the shared recommendation, or null without the resource's id. */
export function cloudhealthRecommendation(
  raw: unknown,
  type: Asset,
): CloudhealthRecommendation | null {
  const target = at(raw, ["targetAsset"]);
  const id = textOrNull(at(target, ["id"]));
  if (id === null) return null;
  const amount = (key: string) => strictNumber(at(raw, [key]));
  const account = accountOf(target);
  const terminate = at(raw, ["terminateRecommendation"]) === true;
  const best = listOrEmpty(at(raw, ["options"])).find((o) => at(o, ["bestFit"]) === true);
  const current = sizeOf(target, type.current);
  const recommended = terminate ? null : sizeOf(best, type.recommended);
  return {
    id,
    provider: type.provider,
    accountId: account.id,
    accountName: account.name,
    service: type.service,
    resource: textOrNull(at(target, [type.resource])),
    resourceName: textOrNull(at(target, ["name"])),
    description: describe(terminate, current, recommended),
    type: terminate ? "terminate" : type.change,
    category: "rightsizing",
    saving: { amount: amount(type.saving), period: "month", currency: null },
    savingBasis: type.basis,
    current,
    recommended,
    currentMonthlyPrice: amount(type.currentPrice),
    projectedMonthlyPrice: amount(type.projectedPrice),
    metrics: listOrEmpty(at(raw, ["currentMetrics"])).map((m) => ({
      name: textOrNull(at(m, ["metricName"])),
      aggregation: textOrNull(at(m, ["aggregation"])),
      value: strictNumber(at(m, ["value"])),
      status: textOrNull(at(m, ["status"])),
    })),
    resourcesAffected: null,
    createdAt: null,
    documentationUrl: null,
    status: textOrNull(at(raw, ["currentUtilizationStatus"])),
  };
}
