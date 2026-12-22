import { z } from "zod";
import {
  type Budget,
  cliDay,
  finiteNumber,
  lastDayOfMonth,
  monthTotal,
  textOrNull,
} from "../../../shared/cost-kit.ts";
import { at, listOrEmpty, mapList, pick } from "../../../shared/json-reply.ts";
import type { NodeKind } from "./node.ts";

/** Only a budget's id: the mutation that deletes budgets deletes any object by its CRN. */
export const budgetIdArg = z
  .string()
  .regex(
    /^crn:\d{1,20}:budget\/[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$/,
    "a budget's CRN, crn:<customer>:budget/<uuid>, from cloudhealth_budget_list",
  );

/** What is read of a budget. Never `createdBy`, a person's name. */
export const BUDGET_FIELDS =
  "cloud name useAmortization isActive fiscalStart fiscalEnd type useRollover data { period amount ... on CategorizedBudgetAllocation { perspectiveId perspectiveGroupId } }";

export const BUDGET: NodeKind = { type: "Budget", label: "budget", fields: BUDGET_FIELDS };

export interface CloudhealthBudgetEntry {
  /** `YYYY-MM`. */
  readonly month: string;
  readonly amount: number | null;
  readonly perspectiveId: string | null;
  readonly perspectiveGroupId: string | null;
}

export type CloudhealthBudget = Budget & {
  readonly id: string;
  readonly cloud: string | null;
  readonly isActive: boolean | null;
  readonly useAmortization: boolean | null;
  readonly useRollover: boolean | null;
  readonly fiscalStart: string | null;
  readonly fiscalEnd: string | null;
  readonly entries: readonly CloudhealthBudgetEntry[];
  /** Entries whose month could not be read. */
  readonly entriesSkipped: number;
};

export const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/** A `YYYY-MM` month, else null. */
export function monthOrNull(value: unknown): string | null {
  return typeof value === "string" && MONTH.test(value) ? value : null;
}

function flag(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

export function budgetEntry(raw: unknown): CloudhealthBudgetEntry | null {
  const month = monthOrNull(at(raw, ["period"]));
  if (month === null) return null;
  return {
    month,
    amount: finiteNumber(at(raw, ["amount"])),
    perspectiveId: textOrNull(at(raw, ["perspectiveId"])),
    perspectiveGroupId: textOrNull(at(raw, ["perspectiveGroupId"])),
  };
}

/** A budget, or null without an id or name. CloudHealth gives no spend and no currency for one. */
export function cloudhealthBudget(raw: unknown, nowMs: number): CloudhealthBudget | null {
  const id = textOrNull(at(raw, ["id"]));
  const name = textOrNull(at(raw, ["name"]));
  if (id === null || name === null) return null;
  const { items: entries, skipped } = mapList(listOrEmpty(at(raw, ["data"])), budgetEntry);
  const fiscalStart = monthOrNull(at(raw, ["fiscalStart"]));
  const fiscalEnd = monthOrNull(at(raw, ["fiscalEnd"]));
  return {
    id,
    name,
    type: textOrNull(at(raw, ["type"])),
    period: "MONTHLY",
    limit: monthTotal(entries, cliDay(nowMs).slice(0, 7)),
    unit: null,
    currency: null,
    actualSpend: null,
    forecastedSpend: null,
    startDate: fiscalStart === null ? null : `${fiscalStart}-01`,
    endDate: fiscalEnd === null ? null : lastDayOfMonth(fiscalEnd),
    cloud: textOrNull(at(raw, ["cloud"])),
    isActive: flag(at(raw, ["isActive"])),
    useAmortization: flag(at(raw, ["useAmortization"])),
    useRollover: flag(at(raw, ["useRollover"])),
    fiscalStart,
    fiscalEnd,
    entries,
    entriesSkipped: skipped,
  };
}

/** What a restore of the budget needs, as CloudHealth wrote it: no person. */
export function budgetPreState(raw: Record<string, unknown>): Record<string, unknown> {
  return {
    ...pick(raw, [
      "id",
      "cloud",
      "name",
      "useAmortization",
      "isActive",
      "fiscalStart",
      "fiscalEnd",
      "type",
      "useRollover",
    ]),
    data: listOrEmpty(raw["data"]).map((e) =>
      pick(e, ["period", "amount", "perspectiveId", "perspectiveGroupId"]),
    ),
  };
}
