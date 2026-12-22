import { textOrNull } from "../../../shared/cost-kit.ts";
import { at } from "../../../shared/json-reply.ts";
import {
  budgetEntry,
  type CloudhealthBudget,
  type CloudhealthBudgetEntry,
  monthOrNull,
} from "./budget.ts";
import { type GqlValue, gqlEnum } from "./graphql.ts";

/** One month's amount, for one group of the budget's perspective when it is split by one. */
export interface EntryArg {
  readonly month: string;
  readonly amount: number;
  readonly perspectiveId?: string | undefined;
  readonly perspectiveGroupId?: string | undefined;
}

export interface BudgetCreateArgs {
  readonly name: string;
  readonly cloud: string;
  readonly fiscalStart: string;
  readonly entries: readonly EntryArg[];
  readonly useAmortization?: boolean | undefined;
  readonly useRollover?: boolean | undefined;
}

export interface BudgetUpdateArgs {
  readonly budgetId: string;
  readonly name?: string | undefined;
  readonly useAmortization?: boolean | undefined;
  readonly useRollover?: boolean | undefined;
  readonly entries?: readonly EntryArg[] | undefined;
}

type Input = Readonly<Record<string, GqlValue | undefined>>;

/** CloudHealth refuses a document over 15,000 tokens, and an entry takes 14. */
const MAX_ENTRIES = 900;

/** The 12 months from `start`, `YYYY-MM`. */
function yearFrom(start: string): string[] {
  const year = Number(start.slice(0, 4));
  const month = Number(start.slice(5));
  return Array.from({ length: 12 }, (_, i) =>
    new Date(Date.UTC(year, month - 1 + i, 1)).toISOString().slice(0, 7),
  );
}

interface Grouped {
  readonly perspectiveId?: string | null | undefined;
  readonly perspectiveGroupId?: string | null | undefined;
}

const groupOf = (entry: Grouped) =>
  JSON.stringify([entry.perspectiveId ?? null, entry.perspectiveGroupId ?? null]);

const identity = (entry: Grouped & { readonly month: string }) =>
  `${entry.month} ${groupOf(entry)}`;

const isHalfGrouped = (entry: Grouped) =>
  ((entry.perspectiveId ?? null) === null) !== ((entry.perspectiveGroupId ?? null) === null);

/** Why the entries do not fit together, whichever budget they are for, or undefined. */
function entriesRefusal(entries: readonly EntryArg[]): string | undefined {
  if (entries.some(isHalfGrouped)) {
    return "an entry needs both perspectiveId and perspectiveGroupId, or neither";
  }
  const perspectives = new Set(entries.map((e) => e.perspectiveId));
  if (perspectives.size > 1) {
    return perspectives.has(undefined)
      ? "give every entry a perspective group, or none"
      : "a budget is split by one perspective";
  }
  const seen = new Set<string>();
  for (const entry of entries) {
    const id = identity(entry);
    if (seen.has(id)) return `entries names ${entry.month} twice for the same group`;
    seen.add(id);
  }
  return undefined;
}

function outsideYear(entries: readonly EntryArg[], first: string, last: string) {
  const outside = entries.find((e) => e.month < first || e.month > last);
  return outside === undefined
    ? undefined
    : `${outside.month} is outside the budget's year, ${first} to ${last}`;
}

export function createRefusal(args: BudgetCreateArgs): string | undefined {
  const months = yearFrom(args.fiscalStart);
  const refusal =
    entriesRefusal(args.entries) ??
    outsideYear(args.entries, args.fiscalStart, months.at(-1) ?? args.fiscalStart);
  if (refusal !== undefined) return refusal;
  // Each entry is a different month of its group by now, so counting them is enough.
  const groups = new Set(args.entries.map(groupOf));
  return args.entries.length === groups.size * months.length
    ? undefined
    : "give all 12 months for each group: CloudHealth may fill in the missing ones itself";
}

export function updateRefusal(args: BudgetUpdateArgs): string | undefined {
  const { name, useAmortization, useRollover, entries } = args;
  if ([name, useAmortization, useRollover, entries].every((v) => v === undefined)) {
    return "give at least one of name, useAmortization, useRollover or entries";
  }
  return entriesRefusal(entries ?? []);
}

/** An entry as CloudHealth takes it. */
function dataOf(entry: Grouped & { readonly month: string; readonly amount: number }): Input {
  return {
    period: entry.month,
    amount: entry.amount,
    perspectiveId: entry.perspectiveId ?? undefined,
    perspectiveGroupId: entry.perspectiveGroupId ?? undefined,
  };
}

export function createInput(args: BudgetCreateArgs): Input {
  const grouped = args.entries.some((e) => e.perspectiveId !== undefined);
  return {
    cloud: gqlEnum(args.cloud),
    name: args.name,
    // Always sent: a budget without it does not show in CloudHealth's Forecasting.
    useAmortization: args.useAmortization ?? false,
    isActive: true,
    fiscalStart: args.fiscalStart,
    fiscalEnd: yearFrom(args.fiscalStart).at(-1),
    type: gqlEnum(grouped ? "CATEGORIZED" : "TOTAL"),
    useRollover: args.useRollover ?? false,
    data: args.entries.map(dataOf),
  };
}

type StoredEntry = CloudhealthBudgetEntry & { readonly amount: number };

interface StoredBudget {
  /** The budget's year, first and last month. */
  readonly first: string;
  readonly last: string;
  /** The perspective the budget is split by, or null. */
  readonly perspective: string | null;
  readonly entries: ReadonlyMap<string, StoredEntry>;
}

/** A stored budget whose amounts cannot be sent back whole, so must not be sent back at all. */
function unsendable(id: string, why: string): Error {
  return new Error(
    `CloudHealth budget ${id} ${why}, so its amounts cannot be updated here; change them in CloudHealth`,
  );
}

/** The stored budget's entries, or an error when one of them would be lost on the way back. */
function storedBudget(raw: Record<string, unknown>, id: string): StoredBudget {
  const first = monthOrNull(raw["fiscalStart"]);
  const last = monthOrNull(raw["fiscalEnd"]);
  const list = raw["data"];
  if (first === null || last === null || !Array.isArray(list) || list.length === 0) {
    throw unsendable(id, "came back without its year or its entries");
  }
  const entries = new Map<string, StoredEntry>();
  const perspectives = new Set<string | null>();
  for (const item of list) {
    const entry = budgetEntry(item);
    if (entry === null || !hasAmount(entry) || isHalfGrouped(entry) || !groupReadable(item)) {
      throw unsendable(id, "has an entry that could not be read");
    }
    if (entries.has(identity(entry))) throw unsendable(id, `has two entries for ${entry.month}`);
    entries.set(identity(entry), entry);
    perspectives.add(entry.perspectiveId);
  }
  if (perspectives.size > 1) throw unsendable(id, "mixes entries of more than one kind");
  const [perspective = null] = perspectives;
  return { first, last, perspective, entries };
}

/** Why the given entries do not fit the stored budget, or undefined. */
function misfit(stored: StoredBudget, given: readonly EntryArg[]): string | undefined {
  if (given.some((e) => (e.perspectiveId ?? null) !== stored.perspective)) {
    return stored.perspective === null
      ? "the budget is not split by a perspective: an entry takes no perspective group"
      : `each entry needs a group of perspective ${stored.perspective}, which the budget is split by`;
  }
  // A group is added whole: a lone month is more likely a mistyped group id.
  const known = new Set([...stored.entries.values()].map(groupOf));
  const partial = given.find(
    (e) => !known.has(groupOf(e)) && given.filter((g) => groupOf(g) === groupOf(e)).length !== 12,
  );
  return partial === undefined
    ? undefined
    : `the budget has no entries for group ${String(partial.perspectiveGroupId)}: give all 12 months to add it`;
}

/**
 * Every stored entry with the given ones laid over. CloudHealth does not say whether an update
 * merges or replaces the entries, so all of them go back: either way the budget ends up the same.
 */
function mergedData(raw: Record<string, unknown>, id: string, given: readonly EntryArg[]): Input[] {
  const stored = storedBudget(raw, id);
  const refusal = outsideYear(given, stored.first, stored.last) ?? misfit(stored, given);
  if (refusal !== undefined) throw new Error(refusal);
  const merged = new Map<string, StoredEntry | EntryArg>(stored.entries);
  for (const entry of given) merged.set(identity(entry), entry);
  if (merged.size > MAX_ENTRIES) {
    throw unsendable(id, `has more than ${String(MAX_ENTRIES)} entries`);
  }
  return [...merged.values()].map(dataOf);
}

function hasAmount(entry: CloudhealthBudgetEntry): entry is StoredEntry {
  return entry.amount !== null;
}

/** Whether a stored entry's group ids are absent or text: anything else would be lost on the way. */
function groupReadable(item: unknown): boolean {
  return ["perspectiveId", "perspectiveGroupId"].every((key) => {
    const value = at(item, [key]) ?? null;
    return value === null || textOrNull(value) !== null;
  });
}

/** Only what is to change: without entries, no amount is sent at all. */
export function updateInput(raw: Record<string, unknown>, args: BudgetUpdateArgs): Input {
  return {
    name: args.name,
    useAmortization: args.useAmortization,
    useRollover: args.useRollover,
    data: args.entries === undefined ? undefined : mergedData(raw, args.budgetId, args.entries),
  };
}

/** Whether the budget an update answered with shows every change that was asked for. */
export function showsUpdate(budget: CloudhealthBudget, args: BudgetUpdateArgs): boolean {
  const amounts = new Map(budget.entries.map((e) => [identity(e), e.amount]));
  return (
    (args.name === undefined || budget.name === args.name) &&
    (args.useAmortization === undefined || budget.useAmortization === args.useAmortization) &&
    (args.useRollover === undefined || budget.useRollover === args.useRollover) &&
    (args.entries ?? []).every((e) => amounts.get(identity(e)) === e.amount)
  );
}
