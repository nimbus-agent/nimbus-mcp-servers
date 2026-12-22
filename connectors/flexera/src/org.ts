/** What a cost answer needs from the organization: its billing centers and its currency. */

import { currencyOrNull, textOrNull } from "../../../shared/cost-kit.ts";
import { at, mapList, strings } from "../../../shared/json-reply.ts";
import type { FlexeraClient } from "./client.ts";

export interface BillingCenter {
  readonly id: string;
  readonly name: string | null;
  readonly description: string | null;
  readonly parentId: string | null;
  /** No billing center above it that this user can see. */
  readonly topLevel: boolean;
}

/** The list in a reply. One without it is an error, not an empty list. */
export function listIn(data: unknown, path: readonly string[], what: string): readonly unknown[] {
  const list = at(data, path);
  if (!Array.isArray(list)) throw new Error(`Flexera's reply has no list of ${what}`);
  return list;
}

export async function billingCenters(
  client: FlexeraClient,
): Promise<{ items: BillingCenter[]; skipped: number }> {
  const { data } = await client.read({ service: "analytics", path: "/billing_centers" });
  const raws = listIn(data, [], "billing centers");
  const visible = new Set(raws.map((raw) => textOrNull(at(raw, ["id"]))));
  return mapList(raws, (raw) => {
    const id = textOrNull(at(raw, ["id"]));
    if (id === null) return null;
    const parentId = textOrNull(at(raw, ["parent_id"]));
    const above = [parentId, ...strings(at(raw, ["ancestor_ids"]))];
    return {
      id,
      name: textOrNull(at(raw, ["name"])),
      description: textOrNull(at(raw, ["description"])),
      parentId,
      topLevel: !above.some((ancestor) => ancestor !== null && visible.has(ancestor)),
    };
  });
}

/**
 * The billing centers a query covers: the ones given, or the top of what this user can see. Those
 * hold everything below them, and Flexera refuses a center beside its own ancestor.
 */
export async function queriedCenters(
  client: FlexeraClient,
  given: readonly string[] | undefined,
): Promise<readonly string[]> {
  if (given !== undefined) return given;
  const { items, skipped } = await billingCenters(client);
  if (skipped > 0) {
    throw new Error("a Flexera billing center could not be read; name them in billingCenterIds");
  }
  const top = items.filter((center) => center.topLevel).map((center) => center.id);
  if (top.length === 0) throw new Error("Flexera shows this user no billing center");
  return top;
}

/** The organization's currency, or null when Flexera does not say or does not let this user see it. */
export async function orgCurrency(client: FlexeraClient): Promise<string | null> {
  try {
    const { data } = await client.read({
      service: "bill-analysis",
      path: "/settings/currency_code",
      version: "0.1",
    });
    return currencyOrNull(at(data, ["value"]));
  } catch {
    // The amounts are still worth having; null says the currency is not known.
    return null;
  }
}
