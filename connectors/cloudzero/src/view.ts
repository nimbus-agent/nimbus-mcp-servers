import { textOrNull } from "../../../shared/cost-kit.ts";
import { asRecord } from "../../../shared/search-filter.ts";

/**
 * A CloudZero View as this connector shows it. A view names who receives its cost trend and
 * budget alerts (email addresses, Slack channels) and which users made and own it: none of that
 * is ever returned. The view is built from an allow-list of fields, never by copying the reply,
 * and its recipients appear only as counts.
 */
export interface CloudzeroView {
  readonly id: string;
  readonly name: string;
  readonly principalDimension: string | null;
  /** Dimension name to values, as CloudZero holds them (tag values included, as cost data). */
  readonly filter: Readonly<Record<string, readonly string[]>>;
  readonly visibility: string | null;
  /** An epoch, as CloudZero writes it. */
  readonly lastUpdated: string | null;
  readonly notifications: { readonly weekly: boolean; readonly monthly: boolean } | null;
  readonly alertRecipients: {
    readonly emailCount: number;
    readonly slackChannelCount: number;
    readonly includeAllOrganizers: boolean;
  };
}

function stringLists(value: unknown): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const record = asRecord(value);
  if (record === undefined) return out;
  for (const [key, list] of Object.entries(record)) {
    if (!Array.isArray(list)) continue;
    out[key] = list.filter((v): v is string => typeof v === "string");
  }
  return out;
}

function notificationsOf(value: unknown): CloudzeroView["notifications"] {
  const record = asRecord(value);
  const weekly = record?.["weekly"];
  const monthly = record?.["monthly"];
  return typeof weekly === "boolean" && typeof monthly === "boolean" ? { weekly, monthly } : null;
}

/** The view in `raw`, or null when it has no id or name. */
export function cloudzeroView(raw: unknown): CloudzeroView | null {
  const record = asRecord(raw);
  const id = textOrNull(record?.["id"]);
  const name = textOrNull(record?.["name"]);
  if (record === undefined || id === null || name === null) return null;
  const connections = asRecord(record["connections"]);
  const email = asRecord(connections?.["email"]);
  const addresses = email?.["addresses"];
  const slack = connections?.["slack"];
  return {
    id,
    name,
    principalDimension: textOrNull(record["principal_dimension"]),
    filter: stringLists(record["filter"]),
    visibility: textOrNull(record["visibility"]),
    lastUpdated: textOrNull(record["last_updated"]),
    notifications: notificationsOf(record["notifications"]),
    alertRecipients: {
      emailCount: Array.isArray(addresses) ? addresses.length : 0,
      slackChannelCount: Array.isArray(slack) ? slack.length : 0,
      includeAllOrganizers: email?.["include_all_organizers"] === true,
    },
  };
}
