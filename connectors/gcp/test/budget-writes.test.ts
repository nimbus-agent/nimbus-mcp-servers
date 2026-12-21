import { describe, expect, test } from "bun:test";
import { approvedStandaloneWrite, withEnv } from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { budgetPatch, toMoney } from "../src/budgets.ts";
import { registerGcpTools } from "../src/tools.ts";
import { BUDGET, DOC_BUDGET, MONTHLY_LAST_PERIOD } from "./gcp-fixtures.ts";
import { ACCT, apiCalls, BUDGETS, google, keyEnv, text, useGcpTools } from "./gcp-harness.ts";

const { tools } = useGcpTools(() => setConnectorMode("gateway"));

const CREATE = {
  billingAccountId: ACCT,
  displayName: "Team budget",
  amount: 1500.25,
  currency: "USD",
  thresholds: [{ percent: 90 }],
};
const CHANNEL = "projects/my-project/notificationChannels/123";

const call = (tool: string, args: Record<string, unknown>) => text(() => tools().call(tool, args));
const bodyOf = (s: string | undefined) => JSON.parse(s ?? "{}") as Record<string, unknown>;

describe("toMoney (Review Focus 4)", () => {
  test("splits an amount into whole units and nanos, carrying a rounded billion into units", () => {
    expect(toMoney(1500.25, "USD")).toEqual({
      currencyCode: "USD",
      units: "1500",
      nanos: 250000000,
    });
    expect(toMoney(100, "EUR")).toEqual({ currencyCode: "EUR", units: "100", nanos: 0 });
    expect(toMoney(1.9999999999, "USD")).toEqual({ currencyCode: "USD", units: "2", nanos: 0 });
    expect(toMoney(1e12, "USD")).toEqual({ currencyCode: "USD", units: "1000000000000", nanos: 0 });
  });
});

describe("gcp_budget_create", () => {
  test("POSTs a budget with a specified amount, thresholds as fractions, projects by number", async () => {
    const http = google(() => JSON.stringify(DOC_BUDGET));
    const out = JSON.parse(
      await call("gcp_budget_create", {
        ...CREATE,
        projectNumbers: ["123456789012"],
        thresholds: [{ percent: 50 }, { percent: 100, basis: "FORECASTED_SPEND" }],
        notificationChannels: [CHANNEL],
      }),
    ) as unknown;
    expect(out).toEqual({ ok: true, budget: BUDGET });
    const [post] = apiCalls(http);
    expect(post?.method).toBe("POST");
    expect(post?.url).toBe(`${BUDGETS}/billingAccounts/${ACCT}/budgets`);
    expect(bodyOf(post?.body)).toEqual({
      displayName: "Team budget",
      budgetFilter: { projects: ["projects/123456789012"], calendarPeriod: "MONTH" },
      amount: { specifiedAmount: { currencyCode: "USD", units: "1500", nanos: 250000000 } },
      thresholdRules: [
        { thresholdPercent: 0.5, spendBasis: "CURRENT_SPEND" },
        { thresholdPercent: 1, spendBasis: "FORECASTED_SPEND" },
      ],
      notificationsRule: { monitoringNotificationChannels: [CHANNEL] },
    });
  });

  test("a last-period budget over a custom period", async () => {
    const http = google(() => JSON.stringify(DOC_BUDGET));
    await call("gcp_budget_create", {
      billingAccountId: ACCT,
      displayName: "Follow",
      amount: undefined,
      currency: undefined,
      lastPeriodAmount: true,
      calendarPeriod: "QUARTER",
      thresholds: [{ percent: 0 }],
    });
    expect(bodyOf(apiCalls(http)[0]?.body)).toMatchObject({
      budgetFilter: { calendarPeriod: "QUARTER" },
      amount: { lastPeriodAmount: {} },
      thresholdRules: [{ thresholdPercent: 0, spendBasis: "CURRENT_SPEND" }],
    });
    google(() => JSON.stringify(DOC_BUDGET));
    const h2 = google(() => JSON.stringify(DOC_BUDGET));
    await call("gcp_budget_create", {
      ...CREATE,
      customPeriod: { startDate: "2026-01-01", endDate: "2026-12-31" },
    });
    expect(bodyOf(apiCalls(h2)[0]?.body)["budgetFilter"]).toEqual({
      customPeriod: {
        startDate: { year: 2026, month: 1, day: 1 },
        endDate: { year: 2026, month: 12, day: 31 },
      },
    });
  });

  test("every refused input is refused by the handler itself, before any request", async () => {
    const http = google(() => undefined);
    const refused: Array<[Record<string, unknown>, string]> = [
      [{ ...CREATE, lastPeriodAmount: true }, "either"],
      [{ ...CREATE, currency: undefined }, "currency"],
      [{ ...CREATE, amount: undefined, currency: undefined }, "either"],
      [
        { ...CREATE, calendarPeriod: "MONTH", customPeriod: { startDate: "2026-01-01" } },
        "calendarPeriod or customPeriod",
      ],
      [
        { ...CREATE, customPeriod: { startDate: "2026-06-01", endDate: "2026-05-31" } },
        "on or after",
      ],
      [{ ...CREATE, customPeriod: { startDate: "2016-12-01" } }, "2017"],
      [
        { ...CREATE, thresholds: [{ percent: 90 }, { percent: 90, basis: "CURRENT_SPEND" }] },
        "twice",
      ],
      [
        {
          ...CREATE,
          amount: undefined,
          currency: undefined,
          lastPeriodAmount: true,
          customPeriod: { startDate: "2026-01-01" },
        },
        "calendar period",
      ],
    ];
    for (const [args, says] of refused) {
      expect(await call("gcp_budget_create", args)).toContain(says);
    }
    for (const args of [
      { ...CREATE, thresholds: [{ percent: -1 }] },
      { ...CREATE, thresholds: [{ percent: 1001 }] },
      { ...CREATE, thresholds: [] },
      { ...CREATE, notificationChannels: Array(6).fill(CHANNEL) },
      { ...CREATE, displayName: "x".repeat(61) },
      { ...CREATE, amount: 0 },
      { ...CREATE, projectNumbers: ["my-project"] },
    ]) {
      expect(await call("gcp_budget_create", args)).toMatch(/invalid|too|number|expected/i);
    }
    expect(apiCalls(http)).toHaveLength(0);
  });
});

describe("budgetPatch", () => {
  test("masks only the fields given; the etag rides in the body, never in the mask", () => {
    expect(budgetPatch(DOC_BUDGET, { displayName: "New" })).toEqual({
      body: { displayName: "New", etag: "etag-1" },
      updateMask: "displayName",
    });
    expect(
      budgetPatch(DOC_BUDGET, {
        amount: 99,
        thresholds: [{ percent: 80 }],
        notificationChannels: [],
      }),
    ).toEqual({
      body: {
        amount: { specifiedAmount: { currencyCode: "USD", units: "99", nanos: 0 } },
        thresholdRules: [{ thresholdPercent: 0.8, spendBasis: "CURRENT_SPEND" }],
        notificationsRule: { monitoringNotificationChannels: [] },
        etag: "etag-1",
      },
      updateMask: "amount,thresholdRules,notificationsRule.monitoringNotificationChannels",
    });
  });

  test("an amount on a last-period budget needs a currency", () => {
    expect(() => budgetPatch(MONTHLY_LAST_PERIOD, { amount: 10 })).toThrow("currency");
    expect(budgetPatch(MONTHLY_LAST_PERIOD, { amount: 10, currency: "EUR" }).body).toMatchObject({
      amount: { specifiedAmount: { currencyCode: "EUR", units: "10", nanos: 0 } },
    });
  });
});

describe("gcp_budget_update", () => {
  test("reads, then PATCHes with an update mask", async () => {
    const http = google((req) =>
      req.method === "GET" || req.method === "PATCH" ? JSON.stringify(DOC_BUDGET) : undefined,
    );
    expect(
      JSON.parse(await call("gcp_budget_update", { budget: BUDGET, displayName: "New" })),
    ).toEqual({
      ok: true,
      budget: BUDGET,
    });
    const [get, patch] = apiCalls(http);
    expect(get?.method).toBe("GET");
    expect(patch?.method).toBe("PATCH");
    expect(patch?.url).toBe(`${BUDGETS}/${BUDGET}?updateMask=displayName`);
    expect(bodyOf(patch?.body)).toEqual({ displayName: "New", etag: "etag-1" });
  });

  test("Review Focus 5: a 409 or 412 reads as changed since it was read, with the upstream snippet", async () => {
    for (const status of [409, 412]) {
      google((req) =>
        req.method === "GET"
          ? JSON.stringify(DOC_BUDGET)
          : { status, body: '{"error":{"status":"ABORTED","message":"etag mismatch"}}' },
      );
      const msg = await call("gcp_budget_update", { budget: BUDGET, displayName: "New" });
      expect(msg).toContain("the budget changed since it was read; read it again");
      expect(msg).toContain("etag mismatch");
    }
  });

  test("nothing to change, or currency alone, is refused before any request", async () => {
    const http = google(() => undefined);
    expect(await call("gcp_budget_update", { budget: BUDGET })).toContain("nothing to change");
    expect(await call("gcp_budget_update", { budget: BUDGET, currency: "USD" })).toContain(
      "nothing to change",
    );
    expect(apiCalls(http)).toHaveLength(0);
  });
});

describe("gcp_budget_delete", () => {
  test("DELETEs the budget; a 404 reads plainly", async () => {
    let http = google(() => "{}");
    expect(JSON.parse(await call("gcp_budget_delete", { budget: BUDGET }))).toEqual({
      ok: true,
      budget: BUDGET,
    });
    expect(apiCalls(http).map((c) => [c.method, c.url])).toEqual([
      ["DELETE", `${BUDGETS}/${BUDGET}`],
    ]);
    http = google(() => ({ status: 404, body: "{}" }));
    expect(await call("gcp_budget_delete", { budget: BUDGET })).toBe(`no budget ${BUDGET}`);
  });
});

describe("the budget writes standalone", () => {
  // A whole amount: the SDK's request digest refuses a fractional argument in standalone mode.
  const WHOLE = { ...CREATE, amount: 1500 };
  const standalone = (scope: string, tool: string, args: Record<string, unknown>) => {
    resetConnectorModeForTests();
    setConnectorMode("standalone");
    return withEnv(keyEnv(), () =>
      approvedStandaloneWrite(registerGcpTools, { NIMBUS_MCP_GCP_WRITE_SCOPE: scope }, tool, args),
    );
  };

  test("create is scoped by billing account", async () => {
    let http = google(() => JSON.stringify(DOC_BUDGET));
    let run = await standalone("billing-account:AAAAAA-BBBBBB-CCCCCC", "gcp_budget_create", WHOLE);
    expect(run.answer).toMatchObject({ ok: false, error: expect.stringContaining("out of scope") });
    expect(apiCalls(http)).toHaveLength(0);
    http = google(() => JSON.stringify(DOC_BUDGET));
    run = await standalone(`billing-account:${ACCT}`, "gcp_budget_create", WHOLE);
    expect(run.answer).toEqual({ ok: true, budget: BUDGET });
  });

  test("update and delete are scoped by budget name, and read the budget before the change", async () => {
    let http = google(() => JSON.stringify(DOC_BUDGET));
    const run = await standalone(
      `budget:billingAccounts/${ACCT}/budgets/other`,
      "gcp_budget_delete",
      {
        budget: BUDGET,
      },
    );
    expect(run.answer).toMatchObject({ ok: false, error: expect.stringContaining("out of scope") });
    expect(apiCalls(http)).toHaveLength(0);
    http = google((req) => (req.method === "DELETE" ? "{}" : JSON.stringify(DOC_BUDGET)));
    const ok = await standalone(`budget:${BUDGET}`, "gcp_budget_delete", { budget: BUDGET });
    expect(ok.answer).toEqual({ ok: true, budget: BUDGET });
    expect(apiCalls(http).map((c) => c.method)).toEqual(["GET", "DELETE"]);
  });
});

describe("final review fixes", () => {
  test("I2: a 400 FAILED_PRECONDITION on a budget PATCH reads as changed since it was read", async () => {
    google((req) =>
      req.method === "GET"
        ? JSON.stringify(DOC_BUDGET)
        : {
            status: 400,
            body: '{"error":{"code":400,"status":"FAILED_PRECONDITION","message":"etag mismatch"}}',
          },
    );
    expect(await call("gcp_budget_update", { budget: BUDGET, displayName: "New" })).toContain(
      "the budget changed since it was read",
    );
  });

  test("I4: a budget read back without an etag is not updated", async () => {
    const http = google((req) =>
      req.method === "GET" ? JSON.stringify({ ...DOC_BUDGET, etag: undefined }) : "{}",
    );
    expect(await call("gcp_budget_update", { budget: BUDGET, displayName: "New" })).toContain(
      "etag",
    );
    expect(apiCalls(http).map((c) => c.method)).toEqual(["GET"]);
  });
});
