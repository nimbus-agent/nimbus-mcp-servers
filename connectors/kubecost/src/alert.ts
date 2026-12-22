/**
 * Kubecost alerts, read only. Kubecost documents no alert write API: alerts are set in its UI or in
 * Helm values, and Helm overwrites UI-made alerts on every pod restart. `/model/alerts/configs`
 * returns the alert config (the shape of the Helm chart's `alerts.json`) and `/model/alerts/status`
 * the running alerts with their schedule. Both shapes are written from Kubecost's alerts page, not
 * from a running instance (UNVERIFIED).
 *
 * An alert's recipients (`ownerContact` emails, `slackWebhookUrl`, `msTeamsWebhookUrl`) are counted
 * or flagged, never copied out: a webhook URL is a credential and an address is a person.
 */

import { strictNumber } from "../../../shared/cost-kit.ts";
import { asRecord } from "../../../shared/search-filter.ts";
import { scrubSecrets } from "./budget.ts";

export interface KubecostAlert {
  readonly id: string | null;
  readonly type: string;
  readonly window: string | null;
  readonly aggregation: string | null;
  readonly filter: string | null;
  readonly threshold: number | null;
  readonly efficiencyThreshold: number | null;
  readonly spendThreshold: number | null;
  readonly baselineWindow: string | null;
  readonly relativeThreshold: number | null;
  readonly costMetric: string | null;
  readonly emailCount: number;
  readonly slackWebhookSet: boolean;
  readonly msTeamsWebhookSet: boolean;
}

export interface KubecostAlertStatus {
  readonly type: string | null;
  readonly window: string | null;
  readonly aggregation: string | null;
  readonly filter: string | null;
  readonly scheduledOn: string | null;
  readonly lastRun: string | null;
  readonly nextRun: string | null;
  readonly lastError: string | null;
}

const TEXT_MAX = 253;
const ERROR_MAX = 500;

/** A non-empty string cut at `max`, else null. */
function text(value: unknown, max = TEXT_MAX): string | null {
  return typeof value === "string" && value !== "" ? value.slice(0, max) : null;
}

/** A non-empty string, scrubbed and then cut at `max`, else null. */
function scrubbedText(value: unknown, max: number): string | null {
  return typeof value === "string" && value !== "" ? scrubSecrets(value).slice(0, max) : null;
}

function isSet(value: unknown): boolean {
  return typeof value === "string" && value !== "";
}

function stringCount(value: unknown): number {
  return Array.isArray(value) ? value.filter((v) => typeof v === "string").length : 0;
}

/** One configured alert, or null when it has no `type`. */
export function kubecostAlert(raw: unknown): KubecostAlert | null {
  const a = asRecord(raw);
  const type = text(a?.["type"]);
  if (a === undefined || type === null) return null;
  return {
    id: text(a["id"]),
    type,
    window: text(a["window"]),
    aggregation: text(a["aggregation"]),
    filter: scrubbedText(a["filter"], TEXT_MAX),
    threshold: strictNumber(a["threshold"]),
    efficiencyThreshold: strictNumber(a["efficiencyThreshold"]),
    spendThreshold: strictNumber(a["spendThreshold"]),
    baselineWindow: text(a["baselineWindow"]),
    relativeThreshold: strictNumber(a["relativeThreshold"]),
    costMetric: text(a["costMetric"]),
    emailCount: stringCount(a["ownerContact"]),
    slackWebhookSet: isSet(a["slackWebhookUrl"]),
    msTeamsWebhookSet: isSet(a["msTeamsWebhookUrl"]),
  };
}

/**
 * One scheduled alert. The alert's own fields come from the entry's `alert` object when it has one,
 * else from the entry itself (the nesting is UNVERIFIED). Undefined when the entry is not an object.
 */
export function kubecostAlertStatus(raw: unknown): KubecostAlertStatus | undefined {
  const entry = asRecord(raw);
  if (entry === undefined) return undefined;
  const alert = asRecord(entry["alert"]) ?? entry;
  return {
    type: text(alert["type"]),
    window: text(alert["window"]),
    aggregation: text(alert["aggregation"]),
    filter: scrubbedText(alert["filter"], TEXT_MAX),
    scheduledOn: text(entry["scheduledOn"]),
    lastRun: text(entry["lastRun"]),
    nextRun: text(entry["nextRun"]),
    lastError: scrubbedText(entry["lastError"], ERROR_MAX),
  };
}

/** What `kubecost_alert_list` returns. */
export interface KubecostAlertConfig {
  readonly alerts: readonly KubecostAlert[];
  readonly globalEmailCount: number;
  readonly globalSlackWebhookSet: boolean;
  readonly globalMsTeamsWebhookSet: boolean;
  readonly skipped: number;
}

/** The alert config of a `/model/alerts/configs` reply: `root.data` when it is an object, else `root`. */
export function kubecostAlertConfig(root: unknown): KubecostAlertConfig {
  const rec = asRecord(root);
  const config = asRecord(rec?.["data"]) ?? rec ?? {};
  const raw = Array.isArray(config["alerts"]) ? config["alerts"] : [];
  const alerts: KubecostAlert[] = [];
  let skipped = 0;
  for (const entry of raw) {
    const alert = kubecostAlert(entry);
    if (alert === null) skipped++;
    else alerts.push(alert);
  }
  return {
    alerts,
    globalEmailCount: stringCount(config["globalAlertEmails"]),
    globalSlackWebhookSet: isSet(config["globalSlackWebhookUrl"]),
    globalMsTeamsWebhookSet: isSet(config["globalMsTeamsWebhookUrl"]),
    skipped,
  };
}

/** The entries of a `/model/alerts/status` reply: a `data` array, or a top-level array. */
export function alertStatusEntries(root: unknown, label: string): readonly unknown[] {
  if (Array.isArray(root)) return root;
  const data = asRecord(root)?.["data"];
  if (Array.isArray(data)) return data;
  if (data === null) return [];
  throw new Error(`${label} returned no alert status list`);
}
