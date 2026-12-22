import { strictNumber, textOrNull } from "../../../shared/cost-kit.ts";
import { asRecord } from "../../../shared/search-filter.ts";

/**
 * One Vantage cost anomaly alert (`GET /anomaly_alerts`). Vantage sends every value as a string;
 * the amounts are read as numbers, or null when a string does not spell one. `status` is
 * Vantage's own value, verbatim: its spec does not list the values (UNVERIFIED).
 */
export interface VantageAnomalyAlert {
  readonly token: string;
  readonly createdAt: string | null;
  readonly alertedAt: string | null;
  readonly category: string | null;
  readonly provider: string | null;
  readonly service: string | null;
  readonly amount: number | null;
  readonly previousAmount: number | null;
  readonly sevenDayAverage: number | null;
  readonly status: string | null;
  readonly feedback: string | null;
  readonly resources: readonly string[];
  readonly costReportToken: string | null;
}

/** One alert, or null when it has no token. */
export function vantageAnomalyAlert(raw: unknown): VantageAnomalyAlert | null {
  const a = asRecord(raw);
  const token = textOrNull(a?.["token"]);
  if (a === undefined || token === null) return null;
  const resources = a["resources"];
  return {
    token,
    createdAt: textOrNull(a["created_at"]),
    alertedAt: textOrNull(a["alerted_at"]),
    category: textOrNull(a["category"]),
    provider: textOrNull(a["provider"]),
    service: textOrNull(a["service"]),
    amount: strictNumber(a["amount"]),
    previousAmount: strictNumber(a["previous_amount"]),
    sevenDayAverage: strictNumber(a["seven_day_average"]),
    status: textOrNull(a["status"]),
    feedback: textOrNull(a["feedback"]),
    resources: Array.isArray(resources)
      ? resources.filter((r): r is string => typeof r === "string")
      : [],
    costReportToken: textOrNull(a["cost_report_token"]),
  };
}
