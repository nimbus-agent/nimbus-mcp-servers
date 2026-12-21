import { afterEach, describe, expect, test } from "bun:test";
import {
  actionGroupId,
  armDay,
  armScope,
  budgetName,
  encodedPath,
  firstOfMonth,
  isoDay,
  isSafeArmSegment,
  parseRecommendationArmId,
  recommendationArmId,
  subscriptionId,
} from "../src/arm-paths.ts";

const SUB = "00000000-0000-0000-0000-000000000000";
const REC = "2e7c72b2d7987ec224a1ebae03398b0fbdaa9a5a6a762e6fcf1c806599744b45";

function refusal(
  schema: { safeParse(v: unknown): { success: boolean; error?: unknown } },
  v: unknown,
) {
  const r = schema.safeParse(v);
  expect(r.success).toBe(false);
  return String(r.error);
}

describe("armScope", () => {
  test("accepts each documented scope form, without a trailing slash", () => {
    for (const s of [
      `/subscriptions/${SUB}`,
      `/subscriptions/${SUB}/resourceGroups/my-rg.1_(x)`,
      "/providers/Microsoft.Billing/billingAccounts/12345:abc_2019-05-31",
      "/providers/Microsoft.Billing/billingAccounts/1/departments/2",
      "/providers/Microsoft.Billing/billingAccounts/1/enrollmentAccounts/2",
      "/providers/Microsoft.Billing/billingAccounts/1/billingProfiles/2",
      "/providers/Microsoft.Billing/billingAccounts/1/billingProfiles/2/invoiceSections/3",
      "/providers/Microsoft.Billing/billingAccounts/1/customers/2",
      "/providers/Microsoft.Management/managementGroups/mg-1",
    ]) {
      expect(armScope.parse(s)).toBe(s);
      expect(armScope.parse(`${s}/`)).toBe(s);
    }
  });

  test("refuses a value that could leave its path, naming the field", () => {
    for (const bad of [
      `/subscriptions/${SUB}/../x`,
      `/subscriptions/${SUB}/./x`,
      `/subscriptions/${SUB}/resourceGroups/a\\b`,
      `/subscriptions/${SUB}?a=1`,
      `/subscriptions/${SUB}#x`,
      `/subscriptions/${SUB}/resourceGroups/a%2Fb`,
      "//evil.example/x",
      `https://management.azure.com/subscriptions/${SUB}`,
      `/subscriptions//resourceGroups/x`,
      `/subscriptions/${SUB}/resourceGroups/a b`,
      `/subscriptions/${SUB}/resourceGroups/a\u0001b`,
      "/subscriptions/not-a-guid",
      `/subscriptions/${SUB}/resourceGroups/rg/providers/Microsoft.Compute/virtualMachines/vm`,
    ]) {
      expect(refusal(armScope, bad)).toContain("scope");
    }
  });
});

describe("the other path values", () => {
  test("subscriptionId is a GUID", () => {
    expect(subscriptionId.parse(SUB)).toBe(SUB);
    expect(refusal(subscriptionId, "x")).toContain("subscription");
  });

  test("budgetName allows letters, digits, . _ - and refuses . and ..", () => {
    expect(budgetName.parse("team.monthly_1-a")).toBe("team.monthly_1-a");
    for (const bad of [".", "..", "a/b", "a b", "", "x".repeat(64)]) {
      expect(refusal(budgetName, bad)).toContain("budget name");
    }
  });

  test("a recommendation id is kept as text and parsed at both levels", () => {
    const onResource = `/subscriptions/${SUB}/resourceGroups/rg/providers/Microsoft.Compute/virtualMachines/vm/providers/Microsoft.Advisor/recommendations/${REC}`;
    const onSub = `/subscriptions/${SUB}/providers/Microsoft.Advisor/recommendations/${REC}`;
    expect(recommendationArmId.parse(onResource)).toBe(onResource);
    expect(parseRecommendationArmId(onResource)).toEqual({
      subscriptionId: SUB,
      resourceUri: `/subscriptions/${SUB}/resourceGroups/rg/providers/Microsoft.Compute/virtualMachines/vm`,
      recommendationName: REC,
    });
    expect(parseRecommendationArmId(onSub)).toEqual({
      subscriptionId: SUB,
      resourceUri: `/subscriptions/${SUB}`,
      recommendationName: REC,
    });
    for (const bad of [
      `/subscriptions/${SUB}/providers/Microsoft.Advisor/recommendations`,
      `/subscriptions/${SUB}/providers/Microsoft.Compute/virtualMachines/${REC}`,
      `/subscriptions/${SUB}/x/../providers/Microsoft.Advisor/recommendations/${REC}`,
      `/subscriptions/${SUB}/providers/Microsoft.Advisor/recommendations/${REC}/suppressions/x`,
      `/subscriptions/${SUB}/providers/Microsoft.Advisor/recommendations/a?b`,
    ]) {
      expect(refusal(recommendationArmId, bad)).toContain("recommendation");
    }
  });

  test("an action group id is one, in any case", () => {
    const ag = `/subscriptions/${SUB}/resourceGroups/rg/providers/microsoft.insights/actionGroups/ops`;
    expect(actionGroupId.parse(ag)).toBe(ag);
    expect(actionGroupId.parse(ag.replace("microsoft.insights", "Microsoft.Insights"))).toContain(
      "Microsoft.Insights",
    );
    expect(refusal(actionGroupId, `/subscriptions/${SUB}/resourceGroups/rg`)).toContain(
      "action group",
    );
  });

  test("dates are real calendar days; a budget start is the first of a month", () => {
    expect(isoDay.parse("2024-02-29")).toBe("2024-02-29");
    expect(refusal(isoDay, "2023-02-29")).toContain("date");
    expect(refusal(isoDay, "2023-13-01")).toContain("date");
    expect(firstOfMonth.parse("2026-12-01")).toBe("2026-12-01");
    expect(refusal(firstOfMonth, "2026-12-02")).toContain("first");
  });

  test("isSafeArmSegment and encodedPath keep every part inside its segment", () => {
    expect(isSafeArmSegment("abc-1.2_x")).toBe(true);
    for (const bad of ["", ".", "..", "a/b", "a\\b", "a?b", "a#b", "a%b", "a b", "a\u0000"]) {
      expect(isSafeArmSegment(bad)).toBe(false);
    }
    expect(encodedPath(`/subscriptions/${SUB}/resourceGroups/r(1)`, "providers", "a b")).toBe(
      `/subscriptions/${SUB}/resourceGroups/r(1)/providers/a%20b`,
    );
  });
});

describe("armDay", () => {
  const tz = process.env["TZ"];
  afterEach(() => {
    if (tz === undefined) delete process.env["TZ"];
    else process.env["TZ"] = tz;
  });

  test("reads a day by pattern, never as local time", () => {
    // TZ changes nothing on Windows; there the pattern alone is what this proves.
    process.env["TZ"] = "Asia/Tokyo";
    expect(armDay(20261103)).toBe("2026-11-03");
    expect(armDay("20261103")).toBe("2026-11-03");
    expect(armDay("2026-11-01T00:00:00")).toBe("2026-11-01");
    expect(armDay("2017-10-01T00:00:00Z")).toBe("2017-10-01");
    for (const bad of [null, "", "2026-13-01", 20261332, "yesterday", 1.5]) {
      expect(armDay(bad)).toBeNull();
    }
  });
});
