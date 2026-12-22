import { z } from "zod";
import { hasControlChar } from "../../../../shared/control-chars.ts";
import {
  costWindow,
  largestGroups,
  MAX_EPOCH_MS,
  textOrNull,
} from "../../../../shared/cost-kit.ts";
import { at, listOrEmpty, mapList } from "../../../../shared/json-reply.ts";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import { type CloudhealthClient, withQuery } from "../client.ts";
import { costReport, GRANULARITIES, type Granularity, TOTAL_MEMBER } from "../cost-report.ts";
import type { ReadRegistrar } from "./registrars.ts";

const COST_HISTORY = "/olap_reports/cost/history";
const DEFAULT_GROUPS = 50;
const MAX_MEMBERS = 1000;

const DIMENSION = "[A-Za-z0-9][A-Za-z0-9_.-]{0,127}";
const DIMENSION_MESSAGE =
  "a dimension name from cloudhealth_cost_dimension_list: letters, digits, '_', '.' and '-' only; time is always included";
const dimensionArg = z.string().regex(new RegExp(`^(?!time$)${DIMENSION}$`), DIMENSION_MESSAGE);
const filterKeyArg = z.string().regex(new RegExp(`^!?(?!time$)${DIMENSION}$`), DIMENSION_MESSAGE);
const memberArg = z
  .string()
  .min(1)
  .max(200)
  .refine((s) => !/[,:]/.test(s) && !hasControlChar(s), {
    message: "a member name, without commas, colons or control characters",
  });
const epochMsArg = z.number().int().min(0).max(MAX_EPOCH_MS);

function costQuery(
  granularity: Granularity,
  groupBy: readonly string[],
  filters: Readonly<Record<string, readonly string[]>>,
): string {
  const params = new URLSearchParams({ interval: granularity });
  for (const name of ["time", ...groupBy]) params.append("dimensions[]", name);
  params.append("measures[]", "cost");
  for (const [key, members] of Object.entries(filters)) {
    const rejected = key.startsWith("!");
    const name = rejected ? key.slice(1) : key;
    params.append("filters[]", `${name}:${rejected ? "reject" : "select"}:${members.join(",")}`);
  }
  params.append("collapse_null_arrays", "1");
  return withQuery(COST_HISTORY, params);
}

/** The first instant after the day or month that starts on `date`. */
function endOf(date: string, granularity: Granularity): number {
  const end = new Date(`${date}T00:00:00Z`);
  if (granularity === "daily") end.setUTCDate(end.getUTCDate() + 1);
  else end.setUTCMonth(end.getUTCMonth() + 1);
  return end.getTime();
}

/** Whether a day or month falls in the window; without `sinceMs` and `untilMs`, each one does. */
function windowOf(
  sinceMs: number | undefined,
  untilMs: number | undefined,
  nowMs: number,
  granularity: Granularity,
): (date: string) => boolean {
  if (sinceMs === undefined && untilMs === undefined) return () => true;
  const { startMs, endMs } = costWindow(sinceMs, untilMs, nowMs, { defaultDays: null });
  return (date) =>
    Date.parse(`${date}T00:00:00Z`) < endMs && endOf(date, granularity) > (startMs ?? 0);
}

function notCovered(dates: readonly string[], granularity: Granularity): Error {
  const shown = (date: string | undefined) =>
    granularity === "daily" ? String(date) : String(date).slice(0, 7);
  const older = granularity === "daily" ? "; use granularity monthly for older cost" : "";
  return new Error(
    `CloudHealth's ${granularity} report covers ${shown(dates[0])} to ${shown(dates.at(-1))}${older}`,
  );
}

/** A report dimension with its members, or null without a name. */
function dimensionOf(raw: unknown) {
  const name = textOrNull(at(raw, ["name"]));
  if (name === null) return null;
  const { items: members } = mapList(listOrEmpty(at(raw, ["members"])), (m) => {
    const member = textOrNull(at(m, ["name"]));
    if (member === null || member === TOTAL_MEMBER) return null;
    return { name: member, label: textOrNull(at(m, ["label"])) };
  });
  return { name, label: textOrNull(at(raw, ["label"])), members };
}

/** Spend from the platform's Cost History report, and the dimensions it can be split by. */
export function registerCostTools(
  reg: ReadRegistrar,
  client: CloudhealthClient,
  now: () => number,
): void {
  reg(
    "cloudhealth_cost_list",
    'List cloud spend from CloudHealth\'s Cost History report (`GET /olap_reports/cost/history`) as the shared cost row `{ date, amount, currency, groups, attributes }`. `granularity` is `daily` (default: the last 31 days, ending yesterday) or `monthly` (the last 12 months, the current one incomplete; a row is dated the first of its month). `groupBy` takes up to 2 dimension names from `cloudhealth_cost_dimension_list`, e.g. `AWS-Account`, `AWS-Service-Category` or a perspective (`Groupset-<id>`); each row\'s `groups` follows that order, with the member\'s label as value, and `attributes` has the member name for each dimension: two members can share a label, and `filters` takes names. `filters` maps a dimension to the member names to keep, or, with a leading `!` on the dimension, to leave out, e.g. `{ "AWS-Service-Category": ["ec2_compute"], "!AWS-Account": ["12"] }`. `sinceMs` and `untilMs` are epoch milliseconds: every UTC day (or month) the window touches is included, and without them the whole report is. `coveredFrom` and `coveredTo` are the first and last date CloudHealth\'s report covers: a longer window is not filled in, and one wholly outside is an error. Only the `groupLimit` largest groups by absolute total are returned (1 to 500, default 50), largest first: when `groupsLeftOut` is not 0, the rows are not the whole spend, and `amountLeftOut` is what the rest add up to. `reportTotal` is CloudHealth\'s own total of the same dates, or null: when the rows and `amountLeftOut` do not add up to it, the members of a dimension overlap or some cost has no member. `currency` is null: the report names none. `skipped` counts cells that could not be read. Returns `{ items, nextCursor, skipped, groupsLeftOut, amountLeftOut, reportTotal, coveredFrom, coveredTo }`; `nextCursor` is always null.',
    z.object({
      granularity: z.enum(GRANULARITIES).optional(),
      groupBy: z
        .array(dimensionArg)
        .max(2)
        .refine((names) => new Set(names).size === names.length, {
          message: "each dimension once",
        })
        .optional(),
      filters: z.record(filterKeyArg, z.array(memberArg).min(1).max(50)).optional(),
      sinceMs: epochMsArg.optional(),
      untilMs: epochMsArg.optional(),
      groupLimit: z.number().int().min(1).max(500).optional(),
    }),
    async (p) => {
      const granularity = p.granularity ?? "daily";
      const groupBy = p.groupBy ?? [];
      const keep = windowOf(p.sinceMs, p.untilMs, now(), granularity);
      const reply = await client.get(costQuery(granularity, groupBy, p.filters ?? {}));
      const { dates, groups, reportTotal, skipped } = costReport(reply, {
        groupBy,
        granularity,
        keep,
      });
      if (dates.length === 0) throw new Error("CloudHealth's cost report covers no dates");
      if (!dates.some(keep)) throw notCovered(dates, granularity);
      const { items, ...leftOut } = largestGroups(groups, p.groupLimit ?? DEFAULT_GROUPS);
      return jsonResult({
        items,
        nextCursor: null,
        skipped,
        ...leftOut,
        reportTotal,
        coveredFrom: dates[0],
        coveredTo: dates.at(-1),
      });
    },
  );

  reg(
    "cloudhealth_cost_dimension_list",
    "List what `cloudhealth_cost_list` can group and filter by (`GET /olap_reports/cost/history/new`). Without `dimension`: `{ items: [{ name, label, memberCount }], skipped }`, one per dimension; a perspective is one named `Groupset-<id>`. With `dimension` (a `name` from that list): `{ name, label, members: [{ name, label }], membersLeftOut }`, at most 1000 members; filters take a member's `name`, cost rows show its `label`. Time is left out: cost is always split by it.",
    z.object({ dimension: dimensionArg.optional() }),
    async (p) => {
      const reply = await client.get(`${COST_HISTORY}/new`);
      const raw = at(reply, ["dimensions"]);
      if (!Array.isArray(raw)) throw new Error("CloudHealth's reply has no list of dimensions");
      const { items, skipped } = mapList(raw, dimensionOf);
      const dimensions = items.filter((d) => d.name !== "time");
      if (p.dimension === undefined) {
        return jsonResult({
          items: dimensions.map(({ name, label, members }) => ({
            name,
            label,
            memberCount: members.length,
          })),
          skipped,
        });
      }
      const found = dimensions.find((d) => d.name === p.dimension);
      if (found === undefined) throw new Error(`no CloudHealth cost dimension ${p.dimension}`);
      return jsonResult({
        ...found,
        members: found.members.slice(0, MAX_MEMBERS),
        membersLeftOut: Math.max(0, found.members.length - MAX_MEMBERS),
      });
    },
  );
}
