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

const URL_RUN = /https?:\/\/[^\s"'<>]+/g;
const EMAIL_ADDRESS = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

/**
 * `text` with every URL replaced by `<url>` and then every email address by `<email>`. URLs go
 * first, so a Teams webhook (whose path holds an `@`) goes whole; a URL runs to a quote,
 * whitespace, `<`, `>` or the end, so a query whose `&` Go escaped as `\u0026` goes with it. A Go
 * HTTP client error quotes the URL it failed on, and an SMTP error its recipient, so every error,
 * `lastError` and `filter` this connector shows passes through here.
 */
export function scrubSecrets(text: string): string {
  return text.replace(URL_RUN, "<url>").replace(EMAIL_ADDRESS, "<email>");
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
 * Throws `<label> <code>: <message>` when a `{ code, data }` reply carries a number `code` other
 * than 200, which Kubecost may send on an HTTP 200. The message is scrubbed and bounded.
 */
export function throwOnFailingCode(root: unknown, prefix: string): void {
  const rec = asRecord(root);
  const code = rec?.["code"];
  if (typeof code !== "number" || code === 200) return;
  const message = rec?.["message"];
  const text = typeof message === "string" ? message : JSON.stringify(root);
  throw new Error(`${prefix} ${String(code)}: ${scrubSecrets(text.slice(0, SNIPPET_MAX))}`);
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
