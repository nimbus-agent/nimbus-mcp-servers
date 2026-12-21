import { describe, expect, test } from "bun:test";
import { setConnectorMode } from "../../../shared/connector-mode.ts";
import { budgetPage, etagOf, moneyAmount, toBudget } from "../src/budgets.ts";
import { BUDGET, DOC_BUDGET, MONTHLY_LAST_PERIOD } from "./gcp-fixtures.ts";
import { ACCT, apiCalls, BUDGETS, google, text, useGcpTools } from "./gcp-harness.ts";

const { tools } = useGcpTools(() => setConnectorMode("gateway"));

describe("moneyAmount (Review Focus 4)", () => {
  test("reads whole units and nanos of the same sign, exactly", () => {
    expect(moneyAmount({ units: "100" })).toBe(100);
    expect(moneyAmount({ units: "-12", nanos: -500000000 })).toBe(-12.5);
    expect(moneyAmount({ nanos: 250000000 })).toBe(0.25);
    expect(moneyAmount({ currencyCode: "USD", units: "0" })).toBe(0);
  });

  test("anything else is unknown, never coerced", () => {
    for (const m of [
      { units: "1.5" },
      { units: "12", nanos: -1 },
      { units: "-12", nanos: 1 },
      { units: "1", nanos: 1_000_000_000 },
      { units: "1e3" },
      { units: 100 },
      { units: "99999999999999999999" },
      null,
      "100",
      {},
    ]) {
      expect(moneyAmount(m)).toBeNull();
    }
  });
});

describe("toBudget", () => {
  test("maps the documented shape to every field", () => {
    expect(toBudget(DOC_BUDGET)).toEqual({
      name: BUDGET,
      displayName: "Team budget",
      type: "COST",
      period: "CUSTOM",
      limit: 1500.25,
      unit: "USD",
      currency: "USD",
      actualSpend: null,
      forecastedSpend: null,
      startDate: "2026-01-01",
      endDate: "2026-12-31",
    });
    expect(etagOf(DOC_BUDGET)).toBe("etag-1");
  });

  test("a last-period budget has no limit or currency; its period is the calendar one", () => {
    expect(toBudget(MONTHLY_LAST_PERIOD)).toMatchObject({
      period: "MONTH",
      limit: null,
      unit: null,
      currency: null,
      startDate: null,
      endDate: null,
    });
  });

  test("a budget with no name is skipped and counted; the next page token becomes the cursor", () => {
    expect(
      budgetPage({ budgets: [DOC_BUDGET, { displayName: "x" }], nextPageToken: "nx" }),
    ).toMatchObject({
      nextCursor: "nx",
      skipped: 1,
    });
    expect(budgetPage(null)).toEqual({ items: [], nextCursor: null, skipped: 0 });
  });
});

describe("budget read tools", () => {
  test("gcp_budget_list sends the page size, page token and project scope, encoded", async () => {
    const http = google(() => JSON.stringify({ budgets: [DOC_BUDGET] }));
    const out = JSON.parse(
      await text(() =>
        tools().call("gcp_budget_list", {
          billingAccountId: ACCT,
          projectId: "my-project",
          cursor: "a&b=c",
        }),
      ),
    ) as { items: unknown[]; nextCursor: string | null };
    expect(out.items).toHaveLength(1);
    expect(out.nextCursor).toBeNull();
    const url = new URL(apiCalls(http)[0]?.url ?? "");
    expect(`${url.origin}${url.pathname}`).toBe(`${BUDGETS}/billingAccounts/${ACCT}/budgets`);
    expect(url.search).toBe("?pageSize=100&pageToken=a%26b%3Dc&scope=projects%2Fmy-project");
  });

  test("gcp_budget_get reads one budget; a 404 reads plainly", async () => {
    let http = google(() => JSON.stringify(DOC_BUDGET));
    const out = JSON.parse(
      await text(() => tools().call("gcp_budget_get", { budget: BUDGET })),
    ) as { limit: number };
    expect(out.limit).toBe(1500.25);
    expect(apiCalls(http)[0]?.url).toBe(`${BUDGETS}/${BUDGET}`);
    http = google(() => ({ status: 404, body: '{"error":{"code":404}}' }));
    expect(await text(() => tools().call("gcp_budget_get", { budget: BUDGET }))).toBe(
      `no budget ${BUDGET}`,
    );
  });

  test("a hostile budget name never reaches the network", async () => {
    const http = google(() => undefined);
    const msg = await text(() =>
      tools().call("gcp_budget_get", { budget: `billingAccounts/${ACCT}/budgets/../../x` }),
    );
    expect(msg).toContain("not a budget name");
    expect(apiCalls(http)).toHaveLength(0);
  });
});
