import { strictNumber, textOrNull } from "../../../shared/cost-kit.ts";
import { asRecord } from "../../../shared/search-filter.ts";

/** A CloudZero Insight: a cost anomaly CloudZero found, or one a person filed. */
export interface CloudzeroInsight {
  readonly id: string;
  readonly title: string | null;
  readonly status: string | null;
  readonly effort: string | null;
  readonly category: string | null;
  readonly costImpact: number | null;
  readonly description: string | null;
  /** An http(s) link only: a link of any other scheme is dropped. */
  readonly link: string | null;
  readonly created: string | null;
  readonly lastUpdated: string | null;
}

export const INSIGHT_STATUSES = ["new", "in_progress", "on_hold", "addressed", "ignored"] as const;
export const EFFORTS = ["not_set", "low", "medium", "high"] as const;

const DESCRIPTION_MAX = 2000;

function httpLink(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? value : null;
  } catch {
    return null;
  }
}

/** The insight in `raw`, or null when it has no id. */
export function cloudzeroInsight(raw: unknown): CloudzeroInsight | null {
  const record = asRecord(raw);
  const id = textOrNull(record?.["id"]);
  if (record === undefined || id === null) return null;
  const description = textOrNull(record["description"]);
  return {
    id,
    title: textOrNull(record["title"]),
    status: textOrNull(record["status"]),
    effort: textOrNull(record["effort"]),
    category: textOrNull(record["category"]),
    costImpact: strictNumber(record["cost_impact"]),
    description: description === null ? null : description.slice(0, DESCRIPTION_MAX),
    link: httpLink(record["link"]),
    created: textOrNull(record["created"]),
    lastUpdated: textOrNull(record["last_updated"]),
  };
}
