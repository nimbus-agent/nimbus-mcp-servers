/** One row of a Flexera budget report. */

import { finiteNumber, utcDay } from "../../../shared/cost-kit.ts";
import { at } from "../../../shared/json-reply.ts";

export const MEASURES = ["budget", "forecast", "spend", "spendMinusForecast"] as const;
export type Measure = (typeof MEASURES)[number];

export type ReportRow = Readonly<Record<Measure, number | null>> & {
  readonly month: string;
  /** False for spend the budget has no segment for. */
  readonly budgeted: boolean | null;
};

/** An amount: null when Flexera leaves it out, undefined when it is there but is no number. */
function amountOf(raw: unknown, key: string): number | null | undefined {
  const value = at(raw, ["metrics", key]);
  return value === undefined || value === null ? null : (finiteNumber(value) ?? undefined);
}

/** The row, or null without a month or with an amount that cannot be read. */
export function reportRow(raw: unknown): ReportRow | null {
  const day = utcDay(at(raw, ["timestamp"]));
  const budget = amountOf(raw, "budgetAmount");
  const forecast = amountOf(raw, "forecastAmount");
  const spend = amountOf(raw, "spendAmount");
  const spendMinusForecast = amountOf(raw, "spendMinusForecast");
  if (
    day === null ||
    budget === undefined ||
    forecast === undefined ||
    spend === undefined ||
    spendMinusForecast === undefined
  ) {
    return null;
  }
  const budgeted = at(raw, ["dimensions", "budgeted"]);
  return {
    month: day.slice(0, 7),
    budgeted: typeof budgeted === "boolean" ? budgeted : null,
    budget,
    forecast,
    spend,
    spendMinusForecast,
  };
}
