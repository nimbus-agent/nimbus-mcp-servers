import { describe, expect, test } from "bun:test";
import { z } from "zod";
import {
  billingAccountId,
  bqJobId,
  bqLocation,
  budgetResourceName,
  costRecommender,
  encodedName,
  exportTable,
  isoDay,
  labelKey,
  location,
  notificationChannel,
  parseRecommendationName,
  projectId,
  projectNumber,
  recommendationName,
  recommenderParent,
  stateMetadata,
} from "../src/gcp-paths.ts";

const ACCT = "01A2B3-C4D5E6-F7A8B9";
const IDLE = "google.compute.instance.IdleResourceRecommender";
const SPEND = "google.cloudbilling.commitment.SpendBasedCommitmentRecommender";
const REC = `projects/my-project/locations/us-central1-a/recommenders/${IDLE}/recommendations/abc-123`;

/** The schema's refusal message for `value`, or "" when it is accepted. */
function refusal(
  schema: {
    safeParse: (v: unknown) => { success: boolean; error?: { issues: { message: string }[] } };
  },
  value: unknown,
): string {
  const r = schema.safeParse(value);
  return r.success ? "" : (r.error?.issues[0]?.message ?? "refused");
}

const HOSTILE = [
  "..",
  ".",
  "",
  "a/../b",
  "a%2Fb",
  "a?b",
  "a#b",
  "a b",
  `a${String.fromCharCode(10)}b`,
  "//evil.example/x",
  "https://evil.example",
  "a`b",
  "a;b",
];

describe("gcp path schemas", () => {
  test("a project number is 1 to 20 ASCII digits, published as that pattern", () => {
    for (const ok of ["0", "7".repeat(20)]) expect(refusal(projectNumber, ok)).toBe("");
    const arabicIndic = String.fromCodePoint(0x0661, 0x0662);
    const bad = ["", "7".repeat(21), "12a", " 12", "12 ", "12\n", "-1", "1.5", arabicIndic];
    for (const value of [...bad, "7".repeat(100_000)]) {
      expect(refusal(projectNumber, value)).toBe("not a project number");
    }
    expect(z.toJSONSchema(projectNumber)).toMatchObject({ pattern: "^[0-9]{1,20}$" });
  });

  test("accept their documented forms", () => {
    expect(refusal(billingAccountId, ACCT)).toBe("");
    expect(refusal(billingAccountId, ACCT.toLowerCase())).toBe("");
    expect(refusal(projectId, "my-project")).toBe("");
    expect(refusal(projectNumber, "123456789012")).toBe("");
    for (const l of ["global", "us-central1", "us-central1-a"])
      expect(refusal(location, l)).toBe("");
    for (const l of ["US", "EU", "us-central1"]) expect(refusal(bqLocation, l)).toBe("");
    expect(refusal(bqJobId, "job_AbC-123")).toBe("");
    expect(refusal(costRecommender, IDLE)).toBe("");
    expect(refusal(budgetResourceName, `billingAccounts/${ACCT}/budgets/b-1_x`)).toBe("");
    expect(refusal(recommendationName, REC)).toBe("");
    expect(
      refusal(
        recommendationName,
        `billingAccounts/${ACCT}/locations/global/recommenders/${SPEND}/recommendations/r1`,
      ),
    ).toBe("");
    expect(refusal(recommenderParent, "projects/my-project")).toBe("");
    expect(refusal(recommenderParent, `billingAccounts/${ACCT}`)).toBe("");
    expect(
      refusal(exportTable, "my-project.billing.gcp_billing_export_v1_01A2B3_C4D5E6_F7A8B9"),
    ).toBe("");
    expect(refusal(labelKey, "team")).toBe("");
    expect(refusal(notificationChannel, "projects/my-project/notificationChannels/123")).toBe("");
    expect(refusal(stateMetadata, { reason: "resized", "ticket.id": "OPS-12/a" })).toBe("");
    expect(refusal(isoDay, "2026-02-28")).toBe("");
  });

  test("refuse a hostile value in every model-chosen field, naming the field", () => {
    const fields: Array<[string, Parameters<typeof refusal>[0], (h: string) => string]> = [
      ["billing account", billingAccountId, (h) => h],
      ["project", projectId, (h) => h],
      ["location", location, (h) => h],
      ["budget", budgetResourceName, (h) => `billingAccounts/${ACCT}/budgets/${h}`],
      [
        "recommendation",
        recommendationName,
        (h) => `${REC.slice(0, REC.lastIndexOf("/") + 1)}${h}`,
      ],
      ["parent", recommenderParent, (h) => `projects/${h}`],
      ["export table", exportTable, (h) => `my-project.billing.${h}`],
      ["label key", labelKey, (h) => h],
      ["job", bqJobId, (h) => h],
    ];
    for (const [name, schema, wrap] of fields) {
      for (const h of HOSTILE) {
        const why = refusal(schema, wrap(h));
        expect({ name, h, refused: why !== "" }).toEqual({ name, h, refused: true });
        expect(why.toLowerCase()).toContain(name);
      }
    }
  });

  test("an export table is three plain parts: no legacy colon, no fourth part, no uppercase project", () => {
    for (const t of [
      "my-project:billing.t",
      "my-project.billing.t.x",
      "My-Project.billing.t",
      "my-project.billing",
      "my-project.bill-ing.t",
      "my-project.billing.t--x",
    ]) {
      expect(refusal(exportTable, t)).not.toBe("");
    }
  });

  test("a recommendation of a non-cost recommender, or a billing-account one of another recommender, is refused", () => {
    expect(
      refusal(
        recommendationName,
        "projects/my-project/locations/global/recommenders/google.iam.policy.Recommender/recommendations/r1",
      ),
    ).not.toBe("");
    expect(
      refusal(
        recommendationName,
        `billingAccounts/${ACCT}/locations/global/recommenders/${IDLE}/recommendations/r1`,
      ),
    ).not.toBe("");
    expect(refusal(costRecommender, "google.compute.instance.MachineTypeRecommender")).not.toBe("");
  });

  test("state metadata keys and values follow the documented patterns, at most 10 entries", () => {
    expect(refusal(stateMetadata, { Bad: "x" })).not.toBe("");
    expect(refusal(stateMetadata, { ok: "has space" })).not.toBe("");
    const many = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`k${String(i)}`, "v"]));
    expect(refusal(stateMetadata, many)).not.toBe("");
  });

  test("isoDay is a real calendar day", () => {
    for (const d of ["2026-02-30", "2026-13-01", "26-01-01", "2026-1-01"]) {
      expect(refusal(isoDay, d)).not.toBe("");
    }
  });

  test("parseRecommendationName and encodedName", () => {
    expect(parseRecommendationName(REC)).toEqual({
      parent: "projects/my-project",
      accountId: "my-project",
      location: "us-central1-a",
      recommender: IDLE,
    });
    expect(encodedName("projects/a b/x")).toBe("projects/a%20b/x");
  });
});

describe("final review fixes", () => {
  test("C1: a recommendation or parent named by project number, as Recommender names them, is accepted", () => {
    const num =
      "projects/123456789012/locations/us-central1-a/recommenders/google.compute.instance.IdleResourceRecommender/recommendations/rec-9";
    expect(refusal(recommendationName, num)).toBe("");
    expect(parseRecommendationName(num)).toMatchObject({
      accountId: "123456789012",
      parent: "projects/123456789012",
    });
    expect(refusal(recommenderParent, "projects/123456789012")).toBe("");
  });

  test("I1: a parent is the whole value: no suffix, no prefix", () => {
    for (const bad of [
      "projects/my-project/locations/global/recommenders/x/recommendations/y",
      "projects/my-project%2Fz",
      "zzz/anything/billingAccounts/012345-012345-012345",
      "billingAccounts/012345-012345-012345/x",
    ]) {
      expect(refusal(recommenderParent, bad)).not.toBe("");
    }
  });
});
