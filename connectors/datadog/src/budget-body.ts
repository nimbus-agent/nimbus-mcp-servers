import { finiteNumber, textOrNull } from "../../../shared/cost-kit.ts";
import { asRecord } from "../../../shared/search-filter.ts";
import { entryTags, monthNumber, monthText } from "./budget.ts";
import { strings } from "./client.ts";
import { type CostFilters, costScope } from "./query.ts";

/** One month's amount, for one combination of the budget's tags. */
export interface EntryArg {
  readonly month: string;
  readonly amount: number;
  readonly tags?: Readonly<Record<string, string>> | undefined;
}

export interface BudgetCreateArgs {
  readonly name: string;
  readonly metric: string;
  readonly filters?: CostFilters | undefined;
  readonly groupBy?: readonly string[] | undefined;
  readonly entries: readonly EntryArg[];
}

export interface BudgetUpdateArgs {
  readonly budgetId: string;
  readonly name?: string | undefined;
  readonly entries?: readonly EntryArg[] | undefined;
}

/** A budget as Datadog takes it. Only these fields are ever sent. */
export interface BudgetBody {
  readonly data: {
    readonly type: "budget";
    /** Absent on a create: without an id, Datadog makes a new budget. */
    readonly id?: string;
    readonly attributes: Record<string, unknown>;
  };
}

interface BodyEntry {
  readonly month: number;
  readonly amount: number;
  readonly tag_filters?: readonly { readonly tag_key: string; readonly tag_value: string }[];
}

/** Not `localeCompare`, which can call two different keys equal and leave them in either order. */
function byCodeUnit(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

/** A tag set's keys, whatever their order. */
function keysOf(tags: Readonly<Record<string, string>>): string {
  return JSON.stringify(Object.keys(tags).sort(byCodeUnit));
}

/** What makes an entry the same one: its month and its tags, whatever their order. */
function identity(month: string, tags: Readonly<Record<string, string>>): string {
  const sorted = Object.keys(tags)
    .sort(byCodeUnit)
    .map((key) => [key, tags[key]]);
  return JSON.stringify([month, sorted]);
}

function bodyEntry(entry: EntryArg): BodyEntry {
  const tags = Object.entries(entry.tags ?? {});
  return {
    month: monthNumber(entry.month),
    amount: entry.amount,
    ...(tags.length === 0
      ? {}
      : { tag_filters: tags.map(([tag_key, tag_value]) => ({ tag_key, tag_value })) }),
  };
}

function total(entries: readonly BodyEntry[]): number {
  return entries.reduce((sum, e) => sum + e.amount, 0);
}

/** Why `entries` cannot be sent, or undefined. `groupBy` is the keys each entry's tags must have. */
export function entriesRefusal(
  entries: readonly EntryArg[],
  groupBy?: readonly string[],
): string | undefined {
  const seen = new Set<string>();
  for (const { month, tags = {} } of entries) {
    if (groupBy !== undefined && keysOf(tags) !== JSON.stringify([...groupBy].sort(byCodeUnit))) {
      const keys = groupBy.length === 0 ? "none" : groupBy.join(", ");
      return `each entry's tags must have exactly the groupBy keys: ${keys}`;
    }
    const id = identity(month, tags);
    if (seen.has(id)) return `entries names ${month} twice with the same tags`;
    seen.add(id);
  }
  return undefined;
}

export function createRefusal(args: BudgetCreateArgs): string | undefined {
  return entriesRefusal(args.entries, args.groupBy ?? []);
}

export function updateRefusal(args: BudgetUpdateArgs): string | undefined {
  if (args.name === undefined && args.entries === undefined) {
    return "give at least one of name or entries";
  }
  return entriesRefusal(args.entries ?? []);
}

export function createBody(args: BudgetCreateArgs): BudgetBody {
  const entries = args.entries.map(bodyEntry);
  const months = entries.map((e) => e.month);
  return {
    data: {
      type: "budget",
      attributes: {
        name: args.name,
        metrics_query: costScope(args.metric, args.filters ?? {}, args.groupBy ?? []),
        start_month: Math.min(...months),
        end_month: Math.max(...months),
        total_amount: total(entries),
        entries,
      },
    },
  };
}

/** A stored budget this connector cannot send back whole, so must not send back at all. */
function unsendable(id: string, why: string): Error {
  return new Error(
    `Datadog budget ${id} ${why}, so it cannot be updated here; change it in Datadog`,
  );
}

/** The stored entries by identity, each as it goes back, or an error when one cannot be read. */
function storedEntries(id: string, raw: unknown): Map<string, { tags: string; entry: BodyEntry }> {
  if (!Array.isArray(raw) || raw.length === 0)
    throw unsendable(id, "came back without its entries");
  const stored = new Map<string, { tags: string; entry: BodyEntry }>();
  for (const item of raw) {
    const month = monthText(asRecord(item)?.["month"]);
    const amount = finiteNumber(asRecord(item)?.["amount"]);
    const tags = entryTags(item);
    if (month === null || amount === null || tags === null) {
      throw unsendable(id, "has an entry that could not be read");
    }
    const key = identity(month, tags);
    if (stored.has(key)) throw unsendable(id, `has two entries for ${month} with the same tags`);
    stored.set(key, { tags: keysOf(tags), entry: bodyEntry({ month, amount, tags }) });
  }
  return stored;
}

/**
 * The whole budget with the changes laid over it. Datadog does not say whether a write merges or
 * replaces the entries, so every stored one goes back: either way the budget ends up the same.
 */
export function updateBody(raw: Record<string, unknown>, args: BudgetUpdateArgs): BudgetBody {
  const id = args.budgetId;
  if (raw["id"] !== id) throw unsendable(id, "came back under another id");
  const a = asRecord(raw["attributes"]) ?? {};
  const name = args.name ?? textOrNull(a["name"]);
  const query = textOrNull(a["metrics_query"]);
  const start = monthText(a["start_month"]);
  const end = monthText(a["end_month"]);
  if (name === null || query === null || start === null || end === null) {
    throw unsendable(id, "came back without its name, query or months");
  }
  const merged = storedEntries(id, a["entries"]);
  const keySets = new Set([...merged.values()].map((e) => e.tags));
  for (const given of args.entries ?? []) {
    const tags = given.tags ?? {};
    if (!keySets.has(keysOf(tags))) {
      const sets = [...keySets].map((s) => strings(JSON.parse(s)).join(", ") || "none");
      throw new Error(
        `each entry's tags must have exactly the budget's keys: ${sets.join(" or ")}`,
      );
    }
    const key = identity(given.month, tags);
    const stored = merged.get(key);
    const entry =
      stored === undefined ? bodyEntry(given) : { ...stored.entry, amount: given.amount };
    merged.set(key, { tags: keysOf(tags), entry });
  }
  const entries = [...merged.values()].map((e) => e.entry);
  const months = [monthNumber(start), monthNumber(end), ...entries.map((e) => e.month)];
  return {
    data: {
      type: "budget",
      id,
      attributes: {
        name,
        metrics_query: query,
        start_month: Math.min(...months),
        end_month: Math.max(...months),
        total_amount: total(entries),
        entries,
        ...(Array.isArray(a["tags"]) ? { tags: strings(a["tags"]) } : {}),
      },
    },
  };
}

/** `body` for the validate endpoint, whose schema has no `tags`. */
export function validationBody(body: BudgetBody): BudgetBody {
  const { tags: _tags, ...attributes } = body.data.attributes;
  return { data: { ...body.data, attributes } };
}
