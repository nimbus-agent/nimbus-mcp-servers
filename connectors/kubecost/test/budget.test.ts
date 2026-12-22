import { describe, expect, it } from "bun:test";
import { budgetData, kubecostBudget, scrubSecrets } from "../src/budget.ts";
import {
  BUDGET,
  EMAIL,
  SECRETS,
  SLACK_WEBHOOK,
  TEAMS_SIG_WEBHOOK,
  TEAMS_WEBHOOK,
  WEEKLY_BUDGET,
} from "./fixtures.ts";

describe("kubecostBudget", () => {
  it("maps a doc-shaped budget to the kit's fields and Kubecost's own", () => {
    expect(kubecostBudget(BUDGET)).toEqual({
      id: "bdg_1",
      name: "budget-rule",
      type: "allocations",
      period: "monthly",
      limit: 400,
      unit: null,
      currency: null,
      actualSpend: 120.5,
      forecastedSpend: null,
      startDate: "2026-12-01",
      endDate: "2027-01-01",
      values: { namespace: ["kubecost"] },
      intervalDay: 1,
      kind: "soft",
      actions: [
        {
          percentage: 25,
          emailCount: 2,
          slackWebhookCount: 1,
          msTeamsWebhookCount: 1,
          lastFired: "2026-12-10T00:00:00Z",
        },
      ],
    });
  });

  it("never carries a recipient", () => {
    const text = JSON.stringify(kubecostBudget(BUDGET));
    for (const secret of SECRETS) expect(text).not.toContain(secret);
    expect(text).not.toContain("@");
    expect(text).not.toContain("hooks.");
  });

  it("reads a numeric string limit, and an unreadable one as null, never 0", () => {
    expect(kubecostBudget({ ...BUDGET, spendLimit: "400" })?.limit).toBe(400);
    expect(kubecostBudget({ ...BUDGET, spendLimit: "n/a" })?.limit).toBeNull();
    expect(kubecostBudget({ ...BUDGET, currentSpend: undefined })?.actualSpend).toBeNull();
  });

  it("falls back to the older `type` field", () => {
    expect(kubecostBudget(WEEKLY_BUDGET)?.type).toBe("allocations");
  });

  it("keeps only string names in values, and drops a category with none left", () => {
    expect(
      kubecostBudget({ ...BUDGET, values: { namespace: ["a", 3, "b"], cluster: [null], x: "y" } })
        ?.values,
    ).toEqual({ namespace: ["a", "b"] });
  });

  it("counts only string recipients", () => {
    const b = kubecostBudget({
      ...BUDGET,
      actions: [{ percentage: "50", emails: [EMAIL, 7], slackWebhooks: "x" }],
    });
    expect(b?.actions).toEqual([
      {
        percentage: 50,
        emailCount: 1,
        slackWebhookCount: 0,
        msTeamsWebhookCount: 0,
        lastFired: null,
      },
    ]);
  });

  it("is null without an id or a name", () => {
    expect(kubecostBudget({ ...BUDGET, id: undefined })).toBeNull();
    expect(kubecostBudget({ ...BUDGET, name: "" })).toBeNull();
    expect(kubecostBudget("nope")).toBeNull();
  });
});

describe("budgetData", () => {
  it("returns the data array of a passing reply", () => {
    expect(budgetData({ code: 200, data: [BUDGET] }, "Kubecost")).toEqual([BUDGET]);
  });

  it("reads data: null as an empty list (Go encodes a nil slice as null)", () => {
    expect(budgetData({ code: 200, data: null }, "Kubecost")).toEqual([]);
  });

  it("throws on a failing code, even on HTTP 200", () => {
    expect(() => budgetData({ code: 500, message: "boom" }, "Kubecost")).toThrow(
      "Kubecost 500: boom",
    );
  });

  it("throws when data is not an array", () => {
    expect(() => budgetData({ code: 200, data: { a: 1 } }, "Kubecost")).toThrow(
      "Kubecost returned no budget list",
    );
    expect(() => budgetData({ code: 200 }, "Kubecost")).toThrow("Kubecost returned no budget list");
  });
});

describe("scrubSecrets", () => {
  it("replaces URLs before emails, so a Teams path with an @ goes whole", () => {
    expect(scrubSecrets(`a ${TEAMS_WEBHOOK} b`)).toBe("a <url> b");
  });

  it("replaces a Slack URL quoted by a Go client error, and an email", () => {
    expect(scrubSecrets(`Post "${SLACK_WEBHOOK}": dial tcp; to ${EMAIL}`)).toBe(
      'Post "<url>": dial tcp; to <email>',
    );
  });

  it("takes a query whose & Go escaped as \\u0026 with the URL", () => {
    const escaped = TEAMS_SIG_WEBHOOK.replaceAll("&", "\\u0026");
    const out = scrubSecrets(`{"msTeamsWebhooks":["${escaped}"]}`);
    expect(out).toBe('{"msTeamsWebhooks":["<url>"]}');
    expect(out).not.toContain("sigsecret");
  });

  it("replaces an address the snippet cut mid-domain, and one with no dot-TLD", () => {
    // The shared sender cuts an error body at 400 characters before it reaches the scrubber.
    expect(scrubSecrets('{"emails":["alice.secret@exam')).toBe('{"emails":["<email>');
    expect(scrubSecrets('"alice.secret@example.c"')).toBe('"<email>"');
    expect(scrubSecrets("to ops@corp, and")).toBe("to <email>, and");
    expect(scrubSecrets("a trailing @")).toBe("a trailing <email>");
    expect(scrubSecrets("a@b@c d")).toBe("<email> d");
  });

  it("reads a long run without an @ once, not once per character", () => {
    const run = "a".repeat(200_000);
    const start = performance.now();
    expect(scrubSecrets(run)).toBe(run);
    // A pattern that starts over at every character needs more than ten seconds here.
    expect(performance.now() - start).toBeLessThan(2_000);
  });

  it("replaces a URL whatever the case of its scheme", () => {
    const path = "://hooks.slack.com/services/T000/B000/slacksecret";
    for (const scheme of ["https", "HTTPS", "HtTpS", "HTTP"]) {
      expect(scrubSecrets(`Post "${scheme}${path}": dial tcp`)).toBe('Post "<url>": dial tcp');
    }
  });
});
