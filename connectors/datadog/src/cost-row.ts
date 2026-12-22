import {
  type CostGroup,
  type CostRow,
  cliDay,
  finiteNumber,
  textOrNull,
} from "../../../shared/cost-kit.ts";
import { asRecord } from "../../../shared/search-filter.ts";
import { at, requiredList, strings } from "./client.ts";

export const DAY_MS = 86_400_000;
export const COST_ENDPOINT = "/api/v2/query/timeseries";

export interface CostRowOptions {
  readonly groupBy: readonly string[];
  /** How many groups to keep, largest first. */
  readonly groupLimit: number;
  readonly startMs: number;
  readonly endMs: number;
}

export interface CostRows {
  readonly items: CostRow[];
  /** Points that were neither a number nor "no data". */
  readonly skipped: number;
  readonly groupsLeftOut: number;
  /** What the left-out groups add up to, credits subtracted. */
  readonly amountLeftOut: number;
}

/**
 * Datadog's schema says a time is in seconds, and its example is in milliseconds: 1e11 is the year
 * 5138 in seconds and 1973 in milliseconds, so either reading is unambiguous for cost data.
 */
function epochMs(time: number): number {
  return time >= 1e11 ? time : time * 1000;
}

const NOT_DAILY =
  "Datadog's cost points are not one per UTC day: they may be longer totals, or days without cost may be missing; ask for one day at a time";

/**
 * The start of each point's UTC day, in epoch milliseconds. Datadog may answer with a larger interval than the day asked for, and
 * a week's cost under one date would be a wrong number, so anything but daily points is an error.
 */
function pointDays(times: readonly unknown[], startMs: number, endMs: number): number[] {
  const days: number[] = [];
  for (const time of times) {
    const ms = typeof time === "number" && Number.isInteger(time) ? epochMs(time) : Number.NaN;
    const previous = days.at(-1);
    if (!Number.isInteger(ms / DAY_MS) || (previous !== undefined && ms <= previous)) {
      throw new Error(NOT_DAILY);
    }
    days.push(ms);
  }
  if ((days[0] ?? startMs) < Math.floor(startMs / DAY_MS) * DAY_MS) {
    throw new Error("Datadog answered with a cost point before the window, maybe a longer total");
  }
  const windowDays = Math.ceil(endMs / DAY_MS) - Math.floor(startMs / DAY_MS);
  if (days.length === 1 && windowDays > 1) {
    throw new Error(
      "Datadog answered with one cost point for a window of several days, which may be their total; ask for one day at a time",
    );
  }
  const gaps = days.slice(1).map((ms, i) => ms - (days[i] ?? 0));
  if (gaps.length > 0 && Math.min(...gaps) !== DAY_MS) throw new Error(NOT_DAILY);
  return days;
}

/** The series' value for each `groupBy` key, from its `key:value` tags, whatever the key's case. */
function groupsOf(series: unknown, groupBy: readonly string[]): CostGroup[] {
  const tags = strings(at(series, ["group_tags"]));
  return groupBy.map((key) => {
    const tag = tags.find((t) => t.toLowerCase().startsWith(`${key.toLowerCase()}:`));
    return { name: `tag:${key}`, value: tag === undefined ? null : tag.slice(key.length + 1) };
  });
}

/** The name of the first of a series' units ("dollar"), or null. */
function unitOf(series: unknown): string | null {
  const units = at(series, ["unit"]);
  return Array.isArray(units) ? textOrNull(at(units[0], ["name"])) : null;
}

/** A timeseries reply as cost rows: the largest groups, and what the rest add up to. */
export function costRows(root: unknown, options: CostRowOptions): CostRows {
  const failure = textOrNull(asRecord(root)?.["errors"]);
  if (failure !== null) {
    throw new Error(`Datadog could not run the cost query: ${failure.slice(0, 200)}`);
  }
  const list = (key: string) => requiredList(root, ["data", "attributes", key], COST_ENDPOINT);
  const times = list("times");
  const series = list("series");
  const values = list("values");
  if (series.length !== values.length) throw misaligned();
  const days = pointDays(times, options.startMs, options.endMs);

  let skipped = 0;
  const groups: { total: number; rows: CostRow[] }[] = [];
  series.forEach((entry, i) => {
    const points = values[i];
    if (!Array.isArray(points) || points.length !== days.length) throw misaligned();
    const named = groupsOf(entry, options.groupBy);
    const unit = unitOf(entry);
    const rows: CostRow[] = [];
    let total = 0;
    days.forEach((day, j) => {
      // Datadog may count the window's end in; that day was not asked for.
      if (day >= options.endMs) return;
      const point: unknown = points[j];
      if (point === null) return;
      const amount = finiteNumber(point);
      if (amount === null) {
        skipped++;
        return;
      }
      total += amount;
      rows.push({
        date: cliDay(day),
        amount,
        currency: null,
        groups: named,
        ...(unit === null ? {} : { attributes: { unit } }),
      });
    });
    if (rows.length > 0) groups.push({ total, rows });
  });

  groups.sort((a, b) => Math.abs(b.total) - Math.abs(a.total));
  const leftOut = groups.slice(options.groupLimit);
  return {
    items: groups.slice(0, options.groupLimit).flatMap((g) => g.rows),
    skipped,
    groupsLeftOut: leftOut.length,
    amountLeftOut: leftOut.reduce((sum, g) => sum + g.total, 0),
  };
}

function misaligned(): Error {
  return new Error("Datadog's cost reply does not line up: its series, times and values differ");
}
