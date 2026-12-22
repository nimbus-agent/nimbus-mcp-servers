/**
 * Kubecost budgets in the cost kit's shape, and the pieces the budget tools share.
 *
 * Written from Kubecost's Budget API page (IBM, Kubecost Self Hosted 2.x), not from a running
 * instance: UNVERIFIED. A budget's `actions` name its alert recipients (emails, Slack and Teams
 * webhook URLs). A webhook URL is a credential and an address is a person, so neither ever
 * leaves this module: a read shows each action's percentage and recipient COUNTS only.
 */

import { type Budget, strictNumber, textOrNull, utcDay } from "../../../shared/cost-kit.ts";
import { asRecord } from "../../../shared/search-filter.ts";

/** One budget action, with its recipients counted, never listed. */
export interface KubecostBudgetAction {
  readonly percentage: number | null;
  readonly emailCount: number;
  readonly slackWebhookCount: number;
  readonly msTeamsWebhookCount: number;
  readonly lastFired: string | null;
}

export type KubecostBudget = Budget & {
  readonly id: string;
  /** The workload categories the budget covers, e.g. `{ namespace: ["kubecost"] }`. */
  readonly values: Readonly<Record<string, readonly string[]>>;
  readonly intervalDay: number | null;
  readonly kind: string | null;
  readonly actions: readonly KubecostBudgetAction[];
};

const URL_RUN = /https?:\/\/[^\s"'<>]+/gi;
/** A run of the characters an address is written in, `@` among them. */
const ADDRESS_RUN = /[^\s"'<>,;:=&|()[\]{}]+/g;

/**
 * Any run holding an `@`, not only a well-formed address: an error snippet is cut before it is
 * scrubbed, so an address may end mid-domain (`alice@exam`), and an internal one may have no
 * dot-TLD (`ops@corp`). Whole runs are matched and then looked into, so a long one without an `@`
 * is read once.
 */
const hideAddress = (run: string): string => (run.includes("@") ? "<email>" : run);

/**
 * `text` with every URL replaced by `<url>` and then every run holding an `@` by `<email>`. URLs
 * go first, so a Teams webhook (whose path holds an `@`) goes whole; a URL runs to a quote,
 * whitespace, `<`, `>` or the end, so a query whose `&` Go escaped as `\u0026` goes with it. A Go
 * HTTP client error quotes the URL it failed on, and an SMTP error its recipient, so every error,
 * `lastError` and `filter` this connector shows passes through here.
 */
export function scrubSecrets(text: string): string {
  return text.replace(URL_RUN, "<url>").replace(ADDRESS_RUN, hideAddress);
}

function stringCount(value: unknown): number {
  return Array.isArray(value) ? value.filter((v) => typeof v === "string").length : 0;
}

function budgetValues(raw: unknown): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const source = asRecord(raw);
  if (source === undefined) return out;
  for (const [key, list] of Object.entries(source)) {
    if (!Array.isArray(list)) continue;
    const names = list.filter((v): v is string => typeof v === "string");
    if (names.length > 0) out[key] = names;
  }
  return out;
}

function budgetAction(raw: unknown): KubecostBudgetAction | undefined {
  const a = asRecord(raw);
  if (a === undefined) return undefined;
  return {
    percentage: strictNumber(a["percentage"]),
    emailCount: stringCount(a["emails"]),
    slackWebhookCount: stringCount(a["slackWebhooks"]),
    msTeamsWebhookCount: stringCount(a["msTeamsWebhooks"]),
    lastFired: textOrNull(a["lastFired"]),
  };
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

/** A budget in the kit's shape, or null when it has no `id` or no `name`. */
export function kubecostBudget(raw: unknown): KubecostBudget | null {
  const b = asRecord(raw);
  const id = nonEmpty(b?.["id"]);
  const name = nonEmpty(b?.["name"]);
  if (b === undefined || id === undefined || name === undefined) return null;
  const window = asRecord(b["window"]);
  const actions = Array.isArray(b["actions"]) ? b["actions"] : [];
  return {
    id,
    name,
    type: textOrNull(b["budgetType"]) ?? textOrNull(b["type"]),
    period: textOrNull(b["interval"]),
    limit: strictNumber(b["spendLimit"]),
    unit: null,
    currency: null,
    actualSpend: strictNumber(b["currentSpend"]),
    forecastedSpend: null,
    startDate: utcDay(window?.["start"]),
    endDate: utcDay(window?.["end"]),
    values: budgetValues(b["values"]),
    intervalDay: strictNumber(b["intervalDay"]),
    kind: textOrNull(b["kind"]),
    actions: actions.flatMap((a) => {
      const action = budgetAction(a);
      return action === undefined ? [] : [action];
    }),
  };
}

const SNIPPET_MAX = 400;

/**
 * The `code` and scrubbed, bounded message of a `{ code, data }` reply whose number `code` is not
 * 200 (Kubecost may send one on an HTTP 200), else undefined.
 */
function failingCode(root: unknown): { code: number; message: string } | undefined {
  const rec = asRecord(root);
  const code = rec?.["code"];
  if (typeof code !== "number" || code === 200) return undefined;
  const message = rec?.["message"];
  const text = typeof message === "string" ? message : JSON.stringify(root);
  return { code, message: scrubSecrets(text.slice(0, SNIPPET_MAX)) };
}

/**
 * Throws `Kubecost refused the budget <what> (code <code>): <message>` on a failing `code`: the
 * body says the write was not applied.
 */
export function throwOnRefusedWrite(root: unknown, what: "write" | "delete"): void {
  const failed = failingCode(root);
  if (failed !== undefined) {
    throw new Error(
      `Kubecost refused the budget ${what} (code ${String(failed.code)}): ${failed.message}`,
    );
  }
}

/** Throws `<prefix> <code>: <message>` on a failing `code` (see {@link failingCode}). */
export function throwOnFailingCode(root: unknown, prefix: string): void {
  const failed = failingCode(root);
  if (failed !== undefined) {
    throw new Error(`${prefix} ${String(failed.code)}: ${failed.message}`);
  }
}

/**
 * The budgets of a `GET /model/budgets` reply. A failing `code` throws; `data: null` with a
 * passing code is an empty list (Go encodes a nil slice as `null`); any other non-array `data` is
 * an error, never an empty list.
 */
export function budgetData(root: unknown, label: string): readonly unknown[] {
  throwOnFailingCode(root, label);
  const data = asRecord(root)?.["data"];
  if (data === null) return [];
  if (!Array.isArray(data)) throw new Error(`${label} returned no budget list`);
  return data;
}

export type BudgetInterval = "weekly" | "monthly";

/** The arguments a budget write takes (the create's are all set; the update's are optional). */
export interface BudgetWriteArgs {
  readonly budgetId?: string | undefined;
  readonly name?: string | undefined;
  readonly budgetType?: string | undefined;
  readonly values?: Readonly<Record<string, readonly string[]>> | undefined;
  readonly interval?: BudgetInterval | undefined;
  readonly intervalDay?: number | undefined;
  readonly spendLimit?: number | undefined;
}

/** Why `day` cannot be the reset day of an `interval` budget, else undefined. */
export function intervalDayRefusal(
  interval: string | null | undefined,
  day: number | undefined,
): string | undefined {
  if (day === undefined) return undefined;
  if (interval === "weekly" && (day < 0 || day > 6)) {
    return "a weekly budget's intervalDay is 0 (Sunday) to 6 (Saturday)";
  }
  if (interval === "monthly" && (day < 1 || day > 31)) {
    return "a monthly budget's intervalDay is a day of the month, 1 to 31";
  }
  return undefined;
}

/**
 * A refusal no consent can lift, else undefined. Called before the prompt and again by the
 * handler, since gateway mode never runs the first. An update's day given without a new interval
 * is judged by the handler once it has read the budget's own interval.
 */
export function budgetRefusal(
  args: BudgetWriteArgs,
  kind: "create" | "update",
): string | undefined {
  if (kind === "create" && args.interval === "monthly" && args.intervalDay === undefined) {
    return "a monthly budget needs intervalDay (the day of the month it resets)";
  }
  if (kind === "update") {
    const changes = [args.name, args.values, args.interval, args.intervalDay, args.spendLimit];
    if (changes.every((c) => c === undefined)) {
      return "give at least one of name, values, interval, intervalDay or spendLimit to change";
    }
    if (args.interval !== undefined && args.intervalDay === undefined) {
      return "give intervalDay with a new interval";
    }
  }
  return args.interval === undefined
    ? undefined
    : intervalDayRefusal(args.interval, args.intervalDay);
}

/**
 * The create's body. Both type fields are sent: IBM's current 2.x docs name it `budgetType`, the
 * older docs `type`, and a Go decoder ignores the one it does not know. `kind: "soft"` is what
 * every doc example sends. No `id` (Kubecost issues one) and no `actions` (never set here).
 */
export function createBody(args: BudgetWriteArgs): Record<string, unknown> {
  return {
    name: args.name,
    type: args.budgetType,
    budgetType: args.budgetType,
    values: args.values,
    kind: "soft",
    interval: args.interval,
    ...(args.intervalDay === undefined ? {} : { intervalDay: args.intervalDay }),
    spendLimit: args.spendLimit,
  };
}

const WELL_FORMED_EMAIL = /^[^\s@*]+@[^\s@*]+$/;

function wellFormedWebhook(value: string): boolean {
  if (value.includes("*")) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

/**
 * Whether a raw budget's actions hold a recipient that is not a plain email or webhook URL: a
 * masked one (`****`), an empty one, or one that is not a string. An update writes the actions
 * back as read, so writing a masked value would replace the real recipient and stop the alert.
 * Whether Kubecost masks recipients on read is UNVERIFIED; this refuses rather than guesses.
 */
export function hasMaskedRecipient(raw: unknown): boolean {
  const actions = asRecord(raw)?.["actions"];
  if (!Array.isArray(actions)) return false;
  return actions.some((action) => {
    const record = asRecord(action);
    if (record === undefined) return false;
    const lists: [string, (v: string) => boolean][] = [
      ["emails", (v) => WELL_FORMED_EMAIL.test(v)],
      ["slackWebhooks", wellFormedWebhook],
      ["msTeamsWebhooks", wellFormedWebhook],
    ];
    return lists.some(([key, ok]) => {
      const list = record[key];
      if (list === undefined || list === null) return false;
      if (!Array.isArray(list)) return true;
      return list.some((v) => typeof v !== "string" || !ok(v));
    });
  });
}

/**
 * The update's body: the budget as read, so every field this connector does not set (`actions`
 * above all, with its recipients) goes back exactly as Kubecost holds it, minus the computed
 * `window` and `currentSpend`, with the given fields replaced and both type fields set to the
 * budget's own type.
 */
export function updateBody(
  read: Readonly<Record<string, unknown>>,
  args: BudgetWriteArgs,
): Record<string, unknown> {
  const { window: _window, currentSpend: _spend, ...kept } = read;
  const type = textOrNull(read["budgetType"]) ?? textOrNull(read["type"]);
  return {
    ...kept,
    ...(type === null ? {} : { type, budgetType: type }),
    ...(args.name === undefined ? {} : { name: args.name }),
    ...(args.values === undefined ? {} : { values: args.values }),
    ...(args.interval === undefined ? {} : { interval: args.interval }),
    ...(args.intervalDay === undefined ? {} : { intervalDay: args.intervalDay }),
    ...(args.spendLimit === undefined ? {} : { spendLimit: args.spendLimit }),
  };
}

/**
 * The budget a write's reply describes: `data` itself when it is an object, else its only entry,
 * else the last entry matching `match` (the new name on a create, the id on an update), else null.
 * A failing `code` throws: the body says the write was not applied.
 */
export function writtenBudget(
  root: unknown,
  match: (b: KubecostBudget) => boolean,
): KubecostBudget | null {
  throwOnRefusedWrite(root, "write");
  const data = asRecord(root)?.["data"];
  if (asRecord(data) !== undefined) return kubecostBudget(data);
  if (!Array.isArray(data)) return null;
  if (data.length === 1) return kubecostBudget(data[0]);
  const mapped = data.map(kubecostBudget).filter((b): b is KubecostBudget => b !== null);
  return mapped.findLast(match) ?? null;
}
