/** Reading every resource change of a change set, within the reply's bounds. */

import { strings } from "../../../../shared/json-reply.ts";
import { parseObject, str } from "./aws-cli.ts";

/** Most resource changes one change-set reply carries. */
const CHANGES_MAX = 500;

/** Most bytes of one change-set reply (the prepare tool's whole answer). */
export const CHANGESET_REPLY_MAX_BYTES = 256 * 1024;

/** Page guard for `NextToken` following, so a misbehaving CLI cannot loop forever. */
const CHANGESET_PAGES_MAX = 100;

type ChangeRow = {
  action: string;
  logicalId: string;
  physicalId?: string;
  resourceType: string;
  replacement: string;
  scope: string[];
};

function changeRowOf(raw: unknown): ChangeRow | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const rc = (raw as Record<string, unknown>)["ResourceChange"];
  if (typeof rc !== "object" || rc === null) return undefined;
  const c = rc as Record<string, unknown>;
  const row: ChangeRow = {
    action: str(c["Action"]) ?? "unknown",
    logicalId: str(c["LogicalResourceId"]) ?? "",
    resourceType: str(c["ResourceType"]) ?? "",
    replacement: str(c["Replacement"]) ?? "unknown",
    scope: strings(c["Scope"]),
  };
  const physical = str(c["PhysicalResourceId"]);
  if (physical !== undefined) row.physicalId = physical;
  return row;
}

/** Every resource change, following `NextToken` by hand. */
export async function collectChanges(
  first: Record<string, unknown>,
  describe: (nextToken?: string) => Promise<string>,
): Promise<ChangeRow[]> {
  const changes: ChangeRow[] = [];
  let page = first;
  for (let pages = 1; ; pages += 1) {
    const raw = page["Changes"];
    for (const item of Array.isArray(raw) ? raw : []) {
      const row = changeRowOf(item);
      if (row !== undefined) changes.push(row);
    }
    if (changes.length > CHANGES_MAX) throw new Error("change set too large");
    const token = str(page["NextToken"]);
    if (token === undefined || token === "") return changes;
    if (pages >= CHANGESET_PAGES_MAX) throw new Error("change set too large");
    // U: whether the CLI paginates describe-change-set itself is unconfirmed; see the README.
    page = parseObject(await describe(token), "describe-change-set"); // NOSONAR S9382: each page needs the previous page's NextToken.
  }
}
