/** The four writes that mark a Recommender recommendation's state. */
import { z } from "zod";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import { encodedName, recommendationName, stateMetadata } from "../gcp-paths.ts";
import type { GoogleCall } from "../google-api.ts";
import { toRecommendation } from "../recommender.ts";
import { type GcpCostContext, googleFailure, googleOrNotFound, isConflict } from "./calls.ts";

const readRecommendation = async (
  google: GoogleCall,
  name: string,
): Promise<Record<string, unknown>> => {
  const { body } = await googleOrNotFound(
    () => google("recommender", "GET", `/v1/${encodedName(name)}`, {}),
    `no recommendation ${name}`,
  );
  return typeof body === "object" && body !== null && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : {};
};
const FROM_ANY = ["ACTIVE", "CLAIMED", "SUCCEEDED", "FAILED"] as const;
const MARKS = [
  {
    tool: "gcp_recommendation_mark_claimed",
    verb: "markClaimed",
    from: FROM_ANY,
    meaning: "you are acting on it",
  },
  {
    tool: "gcp_recommendation_mark_succeeded",
    verb: "markSucceeded",
    from: FROM_ANY,
    meaning: "it was applied",
  },
  {
    tool: "gcp_recommendation_mark_failed",
    verb: "markFailed",
    from: FROM_ANY,
    meaning: "applying it failed",
  },
  {
    tool: "gcp_recommendation_mark_dismissed",
    verb: "markDismissed",
    from: ["ACTIVE"],
    meaning: "it will not be acted on",
  },
] as const;

/** A mark's write config. Its action type is passed as a literal, which the gateway's scan reads. */
const markWrite = (google: GoogleCall, mutates: string) => ({
  mutates,
  recoverable: false,
  capturePreState: async (p: { recommendation: string }) =>
    readRecommendation(google, p.recommendation),
  scopeTargetOf: (p: { recommendation: string }) => ({
    kind: "recommendation",
    value: p.recommendation,
  }),
});

type Mark = (typeof MARKS)[number];

/** The recommendation's etag, refused unless its state allows this mark. */
function markableEtag(mark: Mark, current: Record<string, unknown>): string {
  const stateInfo = current["stateInfo"];
  const now =
    typeof stateInfo === "object" && stateInfo !== null
      ? (stateInfo as Record<string, unknown>)["state"]
      : undefined;
  if (typeof now !== "string" || !(mark.from as readonly string[]).includes(now)) {
    throw new Error(
      `the recommendation is ${typeof now === "string" ? now : "in an unknown state"}; ${mark.tool} applies only from ${mark.from.join(", ")}`,
    );
  }
  const etag = current["etag"];
  if (typeof etag !== "string" || etag === "") {
    throw new Error("the recommendation came back without an etag, so it cannot be marked safely");
  }
  return etag;
}

/** Reads the recommendation, then marks it with the etag read. */
async function markRecommendation(
  google: GoogleCall,
  mark: Mark,
  name: string,
  metadata: Record<string, string> | undefined,
) {
  const etag = markableEtag(mark, await readRecommendation(google, name));
  let reply: unknown;
  try {
    reply = (
      await google(
        "recommender",
        "POST",
        `/v1/${encodedName(name)}:${mark.verb}`,
        {},
        { etag, ...(metadata === undefined ? {} : { stateMetadata: metadata }) },
      )
    ).body;
  } catch (e) {
    if (isConflict(e)) {
      throw new Error(`the recommendation changed since it was read; read it again (${e.message})`);
    }
    return googleFailure(e);
  }
  return jsonResult({
    ok: true,
    recommendation: name,
    state: toRecommendation(reply)?.status ?? null,
  });
}

/** One mark's description and handler. */
const markParts = (google: GoogleCall, tool: Mark["tool"]) => {
  const mark = MARKS.find((m) => m.tool === tool);
  if (mark === undefined) throw new Error(`no mark ${tool}`);
  const takesMetadata = mark.verb !== "markDismissed";
  const state = mark.verb.slice("mark".length).toUpperCase();
  const description = `Mark a cost recommendation ${state}: ${mark.meaning}. Allowed from ${mark.from.join(", ")} only. It is read first and marked with the etag read, so one changed in between is refused. Recommender has no way back to ACTIVE: this cannot be undone.${takesMetadata ? " stateMetadata (up to 10 key/value pairs) is stored with the state." : ""} Changes only the recommendation's state, never the resource. Returns {ok, recommendation, state}.`;
  const run = (name: string, metadata: Record<string, string> | undefined) =>
    markRecommendation(google, mark, name, metadata);
  return { description, run };
};

export function registerRecommendationMarks({ registerWriteTool, google }: GcpCostContext): void {
  // Each mark is registered by its literal id: the gateway's write scan reads the id from the call,
  // and an id read from a table (`mark.tool`) is one it cannot resolve.
  const withMetadata = z.object({
    recommendation: recommendationName,
    stateMetadata: stateMetadata.optional(),
  });
  const claimed = markParts(google, "gcp_recommendation_mark_claimed");
  registerWriteTool(
    "gcp_recommendation_mark_claimed",
    markWrite(google, "gcp.recommendation.mark_claimed"),
    claimed.description,
    withMetadata,
    (p) => claimed.run(p.recommendation, p.stateMetadata),
  );
  const succeeded = markParts(google, "gcp_recommendation_mark_succeeded");
  registerWriteTool(
    "gcp_recommendation_mark_succeeded",
    markWrite(google, "gcp.recommendation.mark_succeeded"),
    succeeded.description,
    withMetadata,
    (p) => succeeded.run(p.recommendation, p.stateMetadata),
  );
  const failed = markParts(google, "gcp_recommendation_mark_failed");
  registerWriteTool(
    "gcp_recommendation_mark_failed",
    markWrite(google, "gcp.recommendation.mark_failed"),
    failed.description,
    withMetadata,
    (p) => failed.run(p.recommendation, p.stateMetadata),
  );
  const dismissed = markParts(google, "gcp_recommendation_mark_dismissed");
  registerWriteTool(
    "gcp_recommendation_mark_dismissed",
    markWrite(google, "gcp.recommendation.mark_dismissed"),
    dismissed.description,
    z.object({ recommendation: recommendationName }),
    (p) => dismissed.run(p.recommendation, undefined),
  );
}
