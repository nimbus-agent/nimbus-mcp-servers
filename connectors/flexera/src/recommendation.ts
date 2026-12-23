/** Flexera's recommendations: the filter they are asked for with, and the shared shape. */

import { z } from "zod";
import { hasControlChar } from "../../../shared/control-chars.ts";
import { finiteNumber, type Recommendation, textOrNull } from "../../../shared/cost-kit.ts";
import { at, pick } from "../../../shared/json-reply.ts";
import type { FlexeraClient } from "./client.ts";
import { listIn } from "./org.ts";

export const TYPES = ["Rate Reduction", "Usage Reduction", "Security"] as const;
export const STATUSES = ["active", "snoozed", "rejected", "realized"] as const;

/** Text quoted into a filter. Flexera documents no escape for a quote, so none is let through. */
export const filterTextArg = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((s) => !/['\\]/.test(s) && !hasControlChar(s), {
      message: "no quote, backslash or control character",
    });

/** An id can hold an Azure resource path, so it is long; it never enters a URL's path. */
export const recommendationIdArg = filterTextArg(1024);

export interface RecommendationFilter {
  readonly status?: readonly (typeof STATUSES)[number][] | undefined;
  readonly vendor?: string | undefined;
  readonly type?: string | undefined;
  readonly accountId?: string | undefined;
  readonly billingCenterId?: string | undefined;
  readonly minSaving?: number | undefined;
}

const quoted = (value: string) => `'${value}'`;
const listed = (values: readonly string[]) => `[${values.map(quoted).join(",")}]`;

/** Every value is from an enum or a {@link filterTextArg}, so quoting it is safe. */
export function recommendationFilter(f: RecommendationFilter): string {
  const equal = (key: string, value: string | undefined) =>
    value === undefined ? [] : [`${key} eq ${quoted(value)}`];
  return [
    `status in ${listed(f.status ?? ["active"])}`,
    ...equal("vendor", f.vendor),
    ...equal("type", f.type),
    ...equal("accountID", f.accountId),
    ...(f.billingCenterId === undefined
      ? []
      : [`billingCenterID in ${listed([f.billingCenterId])}`]),
    ...(f.minSaving === undefined ? [] : [`savings ge ${plainDecimal(f.minSaving)}`]),
  ].join(" and ");
}

/** A number without an exponent, which Flexera's filter does not document. */
function plainDecimal(value: number): string {
  return value.toLocaleString("en-US", { useGrouping: false, maximumFractionDigits: 20 });
}

export type FlexeraRecommendation = Recommendation & {
  readonly accountName: string | null;
  readonly region: string | null;
  readonly resourceType: string | null;
  readonly billingCenterId: string | null;
  readonly billingCenterName: string | null;
  readonly snoozedUntil: string | null;
};

/** The shared shape, or null without an id. Never the tags or the status reason: people write those. */
export function flexeraRecommendation(raw: unknown): FlexeraRecommendation | null {
  const text = (key: string) => textOrNull(at(raw, [key]));
  const id = text("id");
  if (id === null) return null;
  return {
    id,
    provider: text("vendor"),
    accountId: text("accountID"),
    service: text("service"),
    resource: text("resourceID"),
    description: text("recommendation"),
    type: text("type"),
    category: text("policySet"),
    saving: { amount: finiteNumber(at(raw, ["savings"])), period: "month", currency: null },
    resourcesAffected: null,
    createdAt: text("createdAt"),
    documentationUrl: null,
    // Flexera documents that one without a status counts as active.
    status: text("status") ?? "active",
    accountName: text("accountName"),
    region: text("region"),
    resourceType: text("resourceType"),
    billingCenterId: text("billingCenterID"),
    billingCenterName: text("billingCenterName"),
    snoozedUntil: text("snoozedTargetDate"),
  };
}

/** One recommendation as Flexera wrote it. Flexera has no request for one, so the list is asked. */
export async function readRecommendation(client: FlexeraClient, id: string): Promise<unknown> {
  // Without all four statuses named, a realized one would look missing.
  const query = new URLSearchParams({
    filter: `id eq '${id}' and status in ${listed(STATUSES)}`,
    limit: "1",
  });
  const { data } = await client.read({
    service: "recommendations",
    path: `/recommendations/paged?${query.toString()}`,
  });
  const [raw] = listIn(data, ["values"], "recommendations");
  if (at(raw, ["id"]) !== id) throw new Error(`no Flexera recommendation ${id}`);
  return raw;
}

/** What a restore of the status needs, and which recommendation it was: no free text. */
export function recommendationPreState(raw: unknown): Record<string, unknown> {
  return pick(raw, [
    "id",
    "status",
    "snoozedTargetDate",
    "statusUpdatedAt",
    "generationId",
    "recommendation",
    "resourceID",
    "savings",
  ]);
}
