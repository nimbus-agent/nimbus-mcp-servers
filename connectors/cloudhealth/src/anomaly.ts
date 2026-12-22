import { z } from "zod";
import { hasControlChar } from "../../../shared/control-chars.ts";
import { finiteNumber, textOrNull } from "../../../shared/cost-kit.ts";
import { at, listOrEmpty } from "../../../shared/json-reply.ts";
import type { NodeKind } from "./node.ts";

export const anomalyIdArg = z
  .string()
  .regex(
    /^crn:\d{1,20}:cost-anomaly\/.{1,512}$/,
    "a cost anomaly's CRN, crn:<customer>:cost-anomaly/..., from cloudhealth_cost_anomaly_list",
  )
  .refine((id) => !hasControlChar(id), { message: "a CRN has no control characters" });

/** The customer number a CRN starts with. */
export function tenantOf(crn: string): string {
  return crn.split(":")[1] ?? "";
}

/** Feedback without its `id` and `createdBy`, which name the person who gave it. */
export const ANOMALY_FIELDS =
  "accountId accountName cloud startDate endDate duration cost costImpact costImpactPercentage status dimensions { name value } costAnomalyFeedback { feedback createdAt }";

export const ANOMALY: NodeKind = {
  type: "CostAnomaly",
  label: "cost anomaly",
  fields: ANOMALY_FIELDS,
};

export interface AnomalyFeedback {
  readonly feedback: string | null;
  readonly createdAt: string | null;
}

export interface CloudhealthAnomaly {
  readonly id: string;
  readonly accountId: string | null;
  readonly accountName: string | null;
  readonly cloud: string | null;
  readonly startDate: string | null;
  readonly endDate: string | null;
  readonly status: string | null;
  readonly cost: number | null;
  readonly costImpact: number | null;
  readonly costImpactPercentage: number | null;
  /** Null while the anomaly is active. */
  readonly durationDays: number | null;
  readonly dimensions: readonly { readonly name: string | null; readonly value: string | null }[];
  readonly feedback: readonly AnomalyFeedback[];
}

export function anomalyFeedback(raw: unknown): AnomalyFeedback[] {
  return listOrEmpty(at(raw, ["costAnomalyFeedback"])).map((f) => ({
    feedback: textOrNull(at(f, ["feedback"])),
    createdAt: textOrNull(at(f, ["createdAt"])),
  }));
}

/** An anomaly, or null without an id. */
export function cloudhealthAnomaly(raw: unknown): CloudhealthAnomaly | null {
  const text = (key: string) => textOrNull(at(raw, [key]));
  const number = (key: string) => finiteNumber(at(raw, [key]));
  const id = text("id");
  if (id === null) return null;
  const duration = number("duration");
  return {
    id,
    accountId: text("accountId"),
    accountName: text("accountName"),
    cloud: text("cloud"),
    startDate: text("startDate"),
    endDate: text("endDate"),
    status: text("status"),
    cost: number("cost"),
    costImpact: number("costImpact"),
    costImpactPercentage: number("costImpactPercentage"),
    durationDays: duration === null || duration < 0 ? null : duration,
    dimensions: listOrEmpty(at(raw, ["dimensions"])).map((d) => ({
      name: textOrNull(at(d, ["name"])),
      value: textOrNull(at(d, ["value"])),
    })),
    feedback: anomalyFeedback(raw),
  };
}
