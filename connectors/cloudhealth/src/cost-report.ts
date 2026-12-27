import { type CostRow, finiteNumber, textOrNull, utcDay } from "../../../shared/cost-kit.ts";
import { at } from "../../../shared/json-reply.ts";
import { asRecord } from "../../../shared/search-filter.ts";

export const GRANULARITIES = ["daily", "monthly"] as const;
export type Granularity = (typeof GRANULARITIES)[number];

/** CloudHealth leads a dimension with this member, whose cells sum the others. */
export const TOTAL_MEMBER = "total";

export interface CostReportOptions {
  /** The dimensions asked for after time, in order. */
  readonly groupBy: readonly string[];
  readonly granularity: Granularity;
  /** Whether a date (`YYYY-MM-DD`) is in the window. */
  readonly keep: (date: string) => boolean;
}

export interface CostReport {
  /** Every date the report covers, whether kept or not. */
  readonly dates: readonly string[];
  /** One list of rows per combination of members. */
  readonly groups: readonly CostRow[][];
  /** CloudHealth's own total of the kept dates, or null when it is not there for all of them. */
  readonly reportTotal: number | null;
  /** Cells that were neither a number nor "no data". */
  readonly skipped: number;
}

interface Member {
  readonly name: string;
  /** What CloudHealth shows for it, or its name. Two members can share one. */
  readonly label: string;
}

/** A dimension's members; null marks the total. */
type Axis = readonly (Member | null)[];

function misaligned(): Error {
  return new Error("CloudHealth's cost report does not line up: its data and dimensions differ");
}

/** The report's dimensions as `[name, members]`, the ones after time checked against `groupBy`. */
function axesOf(root: unknown, groupBy: readonly string[]): Axis[] {
  const raw = at(root, ["dimensions"]);
  const entries = (Array.isArray(raw) ? raw : []).flatMap((d) => Object.entries(asRecord(d) ?? {}));
  // The first is time; the documentation shows it as `time` and as `Past-12-Months`.
  const names = entries.slice(1).map(([name]) => name);
  if (entries.length !== groupBy.length + 1 || names.some((name, i) => name !== groupBy[i])) {
    throw new Error("CloudHealth's cost report has other dimensions than the ones asked for");
  }
  return entries.map(([, members]) => {
    if (!Array.isArray(members)) throw misaligned();
    return members.map((m) => {
      const name = textOrNull(at(m, ["name"]));
      if (name === null) throw new Error("CloudHealth's cost report has a member without a name");
      if (name === TOTAL_MEMBER) return null;
      return { name, label: textOrNull(at(m, ["label"])) ?? name };
    });
  });
}

/** A time label as `YYYY-MM-DD`; a month is dated its first day. */
function dateOf(label: string, granularity: Granularity): string {
  const date = granularity === "daily" ? label : `${label}-01`;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || utcDay(date) !== date) {
    const unit = granularity === "daily" ? "day" : "month";
    throw new Error(`CloudHealth's cost report has a time label that is not a ${unit}`);
  }
  return date;
}

interface Cell {
  /** The member's index on each axis. */
  readonly at: readonly number[];
  readonly value: unknown;
}

/** Every cell of the cube. A null stands for a whole part without data, at any depth. */
function* cells(value: unknown, axes: readonly Axis[], index: readonly number[]): Generator<Cell> {
  if (value === null) return;
  const axis = axes[index.length];
  if (axis === undefined) {
    // One value per measure, and one measure was asked for.
    if (Array.isArray(value) && value.length !== 1) throw misaligned();
    const cell: unknown = Array.isArray(value) ? value[0] : value;
    if (cell !== null) yield { at: index, value: cell };
    return;
  }
  if (!Array.isArray(value) || value.length !== axis.length) throw misaligned();
  for (const [i, part] of value.entries()) yield* cells(part, axes, [...index, i]);
}

/** What a cell's row is grouped by. The member names go beside the labels, which can repeat. */
function grouping(
  members: readonly Member[],
  groupBy: readonly string[],
): Pick<CostRow, "groups" | "attributes"> {
  const named = members.map((member, i) => ({ ...member, dimension: groupBy[i] ?? "" }));
  const groups = named.map(({ dimension, label }) => ({ name: dimension, value: label }));
  if (named.length === 0) return { groups };
  return {
    groups,
    attributes: Object.fromEntries(named.map(({ dimension, name }) => [dimension, name])),
  };
}

/** The sum of `totals`, or null unless there is one for every date with data. */
function sumOf(totals: ReadonlyMap<string, number>, dates: ReadonlySet<string>): number | null {
  if (totals.size === 0 || totals.size !== dates.size) return null;
  return [...totals.values()].reduce((sum, amount) => sum + amount, 0);
}

/** A reply whose report did not run is an error that names the status. */
function requireReportRan(root: unknown): void {
  const status = at(root, ["status"]);
  if (status === "ok") return;
  throw new Error(
    `CloudHealth could not run the report (status ${String(textOrNull(status)).slice(0, 80)})`,
  );
}

/** What the cells read so far add up to. */
interface Tally {
  /** The rows of each group, keyed by its members' indexes. */
  readonly groups: Map<string, CostRow[]>;
  /** The report's own total of each date. */
  readonly totals: Map<string, number>;
  readonly withData: Set<string>;
  skipped: number;
}

/** Counts one cell of a kept date: as a row, as the date's total, or not at all. */
function addCell(
  tally: Tally,
  date: string,
  index: readonly number[],
  value: unknown,
  axes: readonly Axis[],
  groupBy: readonly string[],
): void {
  const members = index.map((m, i) => axes[i]?.[m] ?? null).filter((m) => m !== null);
  // No member at all is the date's own total; only some is the total of one dimension.
  const isTotal = members.length === 0;
  const isRow = members.length === axes.length;
  if (!isTotal && !isRow) return;
  tally.withData.add(date);
  const amount = finiteNumber(value);
  if (amount === null) {
    if (isRow) tally.skipped++;
    return;
  }
  if (isTotal) tally.totals.set(date, amount);
  if (isRow) {
    const key = index.join(",");
    const row = { date, amount, currency: null, ...grouping(members, groupBy) };
    tally.groups.set(key, [...(tally.groups.get(key) ?? []), row]);
  }
}

/** A cost history reply as cost rows. A shape the documentation does not show is an error. */
export function costReport(root: unknown, options: CostReportOptions): CostReport {
  requireReportRan(root);
  const [time = [], ...axes] = axesOf(root, options.groupBy);
  const times = time.map((t) => (t === null ? null : dateOf(t.label, options.granularity)));

  const tally: Tally = { groups: new Map(), totals: new Map(), withData: new Set(), skipped: 0 };
  for (const cell of cells(at(root, ["data"]), [time, ...axes], [])) {
    const [t = 0, ...index] = cell.at;
    const date = times[t] ?? null;
    if (date === null || !options.keep(date)) continue;
    addCell(tally, date, index, cell.value, axes, options.groupBy);
  }
  return {
    dates: times.filter((date) => date !== null),
    groups: [...tally.groups.values()],
    reportTotal: sumOf(tally.totals, tally.withData),
    skipped: tally.skipped,
  };
}
