/** The Advisor writes: postpone, dismiss and reactivate a recommendation through its suppressions. */
import { z } from "zod";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import { ADVISOR_API_VERSION } from "../advisor.ts";
import { type ArmCall, skipTokenOf } from "../arm.ts";
import {
  encodedPath,
  isSafeArmSegment,
  parseRecommendationArmId,
  recommendationArmId,
} from "../arm-paths.ts";
import { type AzureCostContext, armOrExplain, armOrNotFound } from "./calls.ts";
import { recommendationPath } from "./recommendation-records.ts";

/** The most pages of a subscription's suppressions a reactivate reads. */
const SUPPRESSION_PAGES = 10;

/** The recommendation's raw ARM record: the before-state every Advisor write records. */
async function readRecommendation(arm: ArmCall, id: string): Promise<Record<string, unknown>> {
  const reply = await armOrNotFound(
    () => arm("GET", recommendationPath(id), { "api-version": ADVISOR_API_VERSION }),
    `no Advisor recommendation ${id}`,
  );
  const body = reply.body;
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new Error("Azure returned no readable recommendation");
  }
  return body as Record<string, unknown>;
}

const recommendationScope = (p: { id: string }) => ({
  kind: "advisor-recommendation",
  value: p.id,
});

const advisorWrite = (arm: ArmCall, mutates: string) => ({
  mutates,
  // A postpone or dismissal is a suppression, which azure_advisor_recommendation_reactivate removes.
  recoverable: true,
  capturePreState: async (p: { id: string }) => readRecommendation(arm, p.id),
  scopeTargetOf: recommendationScope,
});

/** PUT one new suppression on the recommendation; `ttl` absent dismisses it until reactivated. */
async function suppress(arm: ArmCall, id: string, ttl: string | undefined): Promise<string> {
  const name = crypto.randomUUID();
  await armOrNotFound(
    () =>
      arm(
        "PUT",
        recommendationPath(id, "suppressions", name),
        { "api-version": ADVISOR_API_VERSION },
        { properties: ttl === undefined ? {} : { ttl } },
      ),
    `no Advisor recommendation ${id}`,
  );
  return name;
}

/**
 * The names of the suppressions the subscription lists for one recommendation. `truncated` when the
 * list was not read to its end within the page limit.
 */
async function suppressionNames(
  arm: ArmCall,
  id: string,
): Promise<{ names: Set<string>; truncated: boolean }> {
  const { subscriptionId: sub } = parseRecommendationArmId(id);
  const prefix = `${id}/suppressions/`.toLowerCase();
  // A Set: a suppression on two pages (the list shifted between them) is deleted once.
  const names = new Set<string>();
  const seen = new Set<string>();
  let token: string | null = null;
  for (let page = 0; page < SUPPRESSION_PAGES; page += 1) {
    const query: Record<string, string> = { "api-version": ADVISOR_API_VERSION };
    if (token !== null) query["$skipToken"] = token;
    const reply = await armOrExplain(() =>
      arm(
        "GET",
        encodedPath(`/subscriptions/${sub}`, "providers", "Microsoft.Advisor", "suppressions"),
        query,
      ),
    );
    const body = reply.body as { value?: unknown; nextLink?: unknown } | null;
    addSuppressionNames(names, body?.value, prefix);
    token = skipTokenOf(body?.nextLink);
    if (token === null || seen.has(token)) return { names, truncated: false };
    seen.add(token);
  }
  return { names, truncated: true };
}

/** Adds the name of each listed suppression whose id is under `prefix` and safe to put in a path. */
function addSuppressionNames(names: Set<string>, value: unknown, prefix: string): void {
  for (const item of Array.isArray(value) ? value : []) {
    const id = (item as { id?: unknown } | null)?.id;
    if (typeof id !== "string" || !id.toLowerCase().startsWith(prefix)) continue;
    const name = id.slice(prefix.length);
    if (isSafeArmSegment(name)) names.add(name);
  }
}

/** Deletes each suppression in turn; a delete that fails is listed after the others are tried. */
async function deleteSuppressions(arm: ArmCall, id: string, names: ReadonlySet<string>) {
  const failed: Array<{ suppression: string; error: string }> = [];
  let reactivated = 0;
  for (const name of names) {
    try {
      await arm("DELETE", recommendationPath(id, "suppressions", name), {
        "api-version": ADVISOR_API_VERSION,
      });
      reactivated += 1;
    } catch (e) {
      failed.push({ suppression: name, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return { reactivated, failed };
}

async function reactivate(arm: ArmCall, id: string) {
  const { names, truncated } = await suppressionNames(arm, id);
  const { reactivated, failed } = await deleteSuppressions(arm, id, names);
  if (names.size === 0) {
    const message = truncated
      ? `the suppression list was not read to its end (${String(SUPPRESSION_PAGES)} pages); no postpone or dismissal found in what was read`
      : "no postpone or dismissal found for this recommendation";
    return jsonResult({ ok: true, id, reactivated: 0, failed: [], message });
  }
  return jsonResult({
    // ok only when every delete succeeded; partial when some did and some did not.
    ok: failed.length === 0,
    id,
    reactivated,
    failed,
    ...(reactivated > 0 && failed.length > 0 ? { partial: true } : {}),
    ...(truncated ? { truncated } : {}),
  });
}

export function registerAdvisorWrites({ registerWriteTool, arm }: AzureCostContext): void {
  registerWriteTool(
    "azure_advisor_recommendation_postpone",
    advisorWrite(arm, "azure.advisor.recommendation.postpone"),
    "Postpone an Azure Advisor recommendation (by its ARM id) for 1-90 days: Advisor hides it until then. Returns {ok, id, suppression, postponedDays}. Undone by azure_advisor_recommendation_reactivate.",
    z.object({ id: recommendationArmId, days: z.number().int().min(1).max(90) }),
    async (p) => {
      const suppression = await suppress(arm, p.id, `${String(p.days).padStart(2, "0")}:00:00:00`);
      return jsonResult({ ok: true, id: p.id, suppression, postponedDays: p.days });
    },
  );

  registerWriteTool(
    "azure_advisor_recommendation_dismiss",
    advisorWrite(arm, "azure.advisor.recommendation.dismiss"),
    "Dismiss an Azure Advisor recommendation (by its ARM id) until it is reactivated. Returns {ok, id, suppression}. Undone by azure_advisor_recommendation_reactivate.",
    z.object({ id: recommendationArmId }),
    async (p) => {
      const suppression = await suppress(arm, p.id, undefined);
      return jsonResult({ ok: true, id: p.id, suppression });
    },
  );

  registerWriteTool(
    "azure_advisor_recommendation_reactivate",
    advisorWrite(arm, "azure.advisor.recommendation.reactivate"),
    `Reactivate a postponed or dismissed Azure Advisor recommendation (by its ARM id): every suppression the subscription lists for it is deleted. Reads at most ${String(SUPPRESSION_PAGES)} pages of the subscription's suppressions. Returns {ok, id, reactivated, failed: [{suppression, error}]}: ok is false when any delete failed, with partial: true when others succeeded; a delete that fails is listed after the others are tried.`,
    z.object({ id: recommendationArmId }),
    async (p) => reactivate(arm, p.id),
  );
}
