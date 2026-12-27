/**
 * The model-chosen names the gcp cost tools put in a URL path or a query, checked at the schema.
 *
 * Every value here reaches a Google REST path (Billing Budget, Recommender, BigQuery) or, for the
 * export table alone, the text of a BigQuery query, where an identifier cannot be a parameter
 * (https://docs.cloud.google.com/bigquery/docs/parameterized-queries). Each is matched against the
 * one form the API documents, so no `.`/`..` segment, `/`, `?`, `#`, `%`, whitespace, control
 * character, backtick or host can get through, and each path segment is encoded again by
 * {@link encodedName} before it is sent.
 */
import { z } from "zod";

const ACCOUNT = "[0-9A-Fa-f]{6}-[0-9A-Fa-f]{6}-[0-9A-Fa-f]{6}";
const PROJECT = "[a-z][a-z0-9-]{4,28}[a-z0-9]";
const LOCATION = "[a-z0-9][a-z0-9-]{0,62}";

/** Recommender's cost recommenders (docs check, 2026-12-21). MachineTypeRecommender is Performance. */
export const COST_RECOMMENDERS = [
  "google.compute.instance.IdleResourceRecommender",
  "google.compute.disk.IdleResourceRecommender",
  "google.compute.address.IdleResourceRecommender",
  "google.compute.image.IdleResourceRecommender",
  "google.compute.commitment.UsageCommitmentRecommender",
  "google.compute.IdleResourceRecommender",
  "google.compute.RightSizeResourceRecommender",
  "google.cloudsql.instance.IdleRecommender",
  "google.cloudsql.instance.OverprovisionedRecommender",
  "google.run.service.CostRecommender",
  "google.storage.bucket.SoftDeleteRecommender",
  "google.bigquery.capacityCommitments.Recommender",
  "google.bigquery.table.PartitionClusterRecommender",
  "google.cloudbilling.commitment.SpendBasedCommitmentRecommender",
] as const;

/** The one cost recommender whose parent is a billing account rather than a project. */
export const BILLING_ACCOUNT_RECOMMENDER =
  "google.cloudbilling.commitment.SpendBasedCommitmentRecommender";

const COST_SET: ReadonlySet<string> = new Set(COST_RECOMMENDERS);

/** The whole value, alternation included: `^a|b$` would anchor only one end of each branch. */
const anchored = (body: string): RegExp => new RegExp(`^(?:${body})$`);
const NUMBER = "[0-9]{1,20}";
/** Recommender names a project by its NUMBER in the names it returns; a caller may use the id. */
const PROJECT_OR_NUMBER = `${PROJECT}|${NUMBER}`;

export const billingAccountId = z
  .string()
  .regex(anchored(ACCOUNT), "not a billing account id (XXXXXX-XXXXXX-XXXXXX)");

export const projectId = z.string().regex(anchored(PROJECT), "not a project id");

// Spelled `[0-9]`: a tool's input schema publishes this pattern's source.
export const projectNumber = z.string().regex(new RegExp(`^${NUMBER}$`), "not a project number");

/** A Recommender location: `global`, a region or a zone. */
export const location = z
  .string()
  .regex(anchored(LOCATION), "not a location (global, a region or a zone)");

/** A BigQuery job location: `US`, `EU` or a region. */
export const bqLocation = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,62}$/, "not a BigQuery location");

export const bqJobId = z.string().regex(/^[A-Za-z0-9_-]{1,1024}$/, "not a BigQuery job id");

export const costRecommender = z.enum(COST_RECOMMENDERS, {
  message: "not a cost recommender",
});

export const budgetResourceName = z
  .string()
  .regex(
    anchored(`billingAccounts/${ACCOUNT}/budgets/[A-Za-z0-9_-]{1,128}`),
    "not a budget name (billingAccounts/<account>/budgets/<id>)",
  );

const PROJECT_REC = anchored(
  `projects/(${PROJECT_OR_NUMBER})/locations/(${LOCATION})/recommenders/([A-Za-z0-9.]{1,128})/recommendations/[A-Za-z0-9_-]{1,256}`,
);
const ACCOUNT_REC = anchored(
  `billingAccounts/(${ACCOUNT})/locations/(${LOCATION})/recommenders/([A-Za-z0-9.]{1,128})/recommendations/[A-Za-z0-9_-]{1,256}`,
);

/** The parts of a recommendation name, or null when it is not a cost recommendation's name. */
function recommendationParts(
  name: string,
): { parent: string; accountId: string; location: string; recommender: string } | null {
  const p = PROJECT_REC.exec(name);
  if (p !== null) {
    const [, accountId = "", loc = "", recommender = ""] = p;
    return COST_SET.has(recommender)
      ? { parent: `projects/${accountId}`, accountId, location: loc, recommender }
      : null;
  }
  const b = ACCOUNT_REC.exec(name);
  if (b !== null) {
    const [, accountId = "", loc = "", recommender = ""] = b;
    return recommender === BILLING_ACCOUNT_RECOMMENDER
      ? { parent: `billingAccounts/${accountId}`, accountId, location: loc, recommender }
      : null;
  }
  return null;
}

/**
 * A COST recommendation's full name, so a cost tool can never mark an IAM, security or performance
 * one: a project's, of a cost recommender, or a billing account's, of the spend-based commitment one.
 */
export const recommendationName = z
  .string()
  .refine(
    (s) => recommendationParts(s) !== null,
    "not a cost recommendation name (projects/<p>/locations/<l>/recommenders/<cost recommender>/recommendations/<id>)",
  );

export function parseRecommendationName(name: string): {
  parent: string;
  accountId: string;
  location: string;
  recommender: string;
} {
  const parts = recommendationParts(name);
  if (parts === null) throw new Error("not a cost recommendation name");
  return parts;
}

export const recommenderParent = z
  .string()
  .regex(
    anchored(`projects/(?:${PROJECT_OR_NUMBER})|billingAccounts/${ACCOUNT}`),
    "not a recommender parent (projects/<id> or billingAccounts/<id>)",
  );

/** `project.dataset.table`, plain parts only: it is interpolated into SQL, as identifiers must be. */
export const exportTable = z
  .string()
  .regex(
    anchored(String.raw`${PROJECT}\.[A-Za-z0-9_]{1,1024}\.[A-Za-z0-9_]{1,1024}`),
    "not an export table (project.dataset.table)",
  );

export const labelKey = z.string().regex(/^[a-z][a-z0-9_-]{0,62}$/, "not a label key");

export const notificationChannel = z
  .string()
  .regex(
    anchored(`projects/${PROJECT}/notificationChannels/[0-9]{1,20}`),
    "not a notification channel (projects/<id>/notificationChannels/<n>)",
  );

/** Recommender's `stateMetadata`: the documented key and value patterns, at most 10 entries. */
export const stateMetadata = z
  .record(
    z.string().regex(/^[a-z0-9][a-z0-9_.-]{0,62}$/, "not a state metadata key"),
    z.string().regex(/^[a-zA-Z0-9_./-]{0,255}$/, "not a state metadata value"),
  )
  .refine((m) => Object.keys(m).length <= 10, "state metadata takes at most 10 entries");

/** A real calendar day, `YYYY-MM-DD`. */
export const isoDay = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "not a day (YYYY-MM-DD)")
  .refine((s) => {
    const d = new Date(`${s}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
  }, "not a calendar day");

/** A resource name as a URL path: each segment encoded, `/` kept. */
export function encodedName(name: string): string {
  return name
    .split("/")
    .map((s) => encodeURIComponent(s))
    .join("/");
}
