import { finiteNumber, textOrNull } from "../../../shared/cost-kit.ts";
import { asRecord } from "../../../shared/search-filter.ts";
import { isoOrNull, strings } from "./client.ts";

/** One cost anomaly. Who dismissed it is left out: Datadog may give an email address. */
export interface DatadogAnomaly {
  readonly id: string;
  readonly provider: string | null;
  readonly start: string | null;
  readonly end: string | null;
  readonly actualCost: number | null;
  readonly anomalousCostChange: number | null;
  readonly maxCost: number | null;
  readonly dimensions: Readonly<Record<string, string>>;
  readonly correlatedTags: Readonly<Record<string, readonly string[]>>;
  readonly query: string | null;
  readonly dismissal: {
    readonly cause: string | null;
    readonly message: string | null;
    readonly updatedAt: string | null;
  } | null;
}

/** A raw anomaly, or null when it has no id. */
export function datadogAnomaly(raw: unknown): DatadogAnomaly | null {
  const row = asRecord(raw);
  const id = textOrNull(row?.["uuid"]);
  if (row === undefined || id === null) return null;
  const dismissal = asRecord(row["dismissal"]);
  return {
    id,
    provider: textOrNull(row["provider"]),
    start: isoOrNull(row["anomaly_start"]),
    end: isoOrNull(row["anomaly_end"]),
    actualCost: finiteNumber(row["actual_cost"]),
    anomalousCostChange: finiteNumber(row["anomalous_cost_change"]),
    maxCost: finiteNumber(row["max_cost"]),
    dimensions: Object.fromEntries(
      Object.entries(asRecord(row["dimensions"]) ?? {}).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    ),
    correlatedTags: Object.fromEntries(
      Object.entries(asRecord(row["correlated_tags"]) ?? {}).map(([key, v]) => [key, strings(v)]),
    ),
    query: textOrNull(row["query"]),
    dismissal:
      dismissal === undefined
        ? null
        : {
            cause: textOrNull(dismissal["cause"]),
            message: textOrNull(dismissal["message"]),
            updatedAt: isoOrNull(dismissal["updated_at"]),
          },
  };
}
