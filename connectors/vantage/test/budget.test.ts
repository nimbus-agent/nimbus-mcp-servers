import { describe, expect, it } from "bun:test";
import { vantageBudget } from "../src/budget.ts";
import { BUDGET } from "./fixtures.ts";

const TODAY = "2026-12-15";

/** BUDGET with `patch` laid over it. */
function budget(patch: Record<string, unknown>): Record<string, unknown> {
  return { ...BUDGET, ...patch };
}

describe("vantageBudget", () => {
  it("maps a spec-shaped budget to every field", () => {
    expect(vantageBudget(BUDGET, TODAY)).toEqual({
      token: "bdgt_example",
      name: "Production",
      type: "cost",
      unit: null,
      period: "1 month",
      limit: 1234.5,
      currency: null,
      actualSpend: 900.25,
      forecastedSpend: null,
      startDate: "2026-12-01",
      endDate: "2026-12-31",
      costReportToken: "rprt_example",
      workspaceToken: "wrkspc_example",
      periods: [
        { startDate: "2026-11-01", endDate: "2026-11-30", amount: 1000 },
        { startDate: "2026-12-01", endDate: "2026-12-31", amount: 1234.5 },
      ],
      cadence: { startsAt: "2026-01-01", intervalCount: 1, intervalUnit: "month" },
    });
  });

  it("reads an amount string that does not spell a number as null, and keeps the budget", () => {
    for (const bad of ["12,50", "abc", ""]) {
      const b = vantageBudget(
        budget({ periods: [{ start_at: "2026-12-01", end_at: null, amount: bad }] }),
        TODAY,
      );
      expect(b?.limit).toBeNull();
      expect(b?.periods[0]?.amount).toBeNull();
    }
    const negative = vantageBudget(
      budget({ periods: [{ start_at: "2026-12-01", end_at: null, amount: "-0.50" }] }),
      TODAY,
    );
    expect(negative?.limit).toBe(-0.5);
  });

  describe("the current period", () => {
    it("is the open-ended period that has started", () => {
      const b = vantageBudget(
        budget({
          periods: [
            { start_at: "2026-10-01", end_at: "2026-10-31", amount: "1" },
            { start_at: "2026-11-01", end_at: null, amount: "2" },
          ],
        }),
        TODAY,
      );
      expect([b?.startDate, b?.endDate, b?.limit]).toEqual(["2026-11-01", null, 2]);
    });

    it("is the later-starting of two that both cover today", () => {
      const b = vantageBudget(
        budget({
          periods: [
            { start_at: "2026-12-10", end_at: "2026-12-31", amount: "2" },
            { start_at: "2026-12-01", end_at: "2026-12-31", amount: "1" },
          ],
        }),
        TODAY,
      );
      expect(b?.startDate).toBe("2026-12-10");
      expect(b?.limit).toBe(2);
    });

    it("is the earliest upcoming period when none covers today, even with past ones", () => {
      for (const past of [[], [{ start_at: "2026-10-01", end_at: "2026-10-31", amount: "9" }]]) {
        const b = vantageBudget(
          budget({
            periods: [
              ...past,
              { start_at: "2027-12-01", end_at: "2027-12-31", amount: "3" },
              { start_at: "2027-01-01", end_at: "2027-01-31", amount: "4" },
            ],
          }),
          TODAY,
        );
        expect([b?.startDate, b?.endDate, b?.limit]).toEqual(["2027-01-01", "2027-01-31", 4]);
      }
    });

    it("is the latest period when every period is past", () => {
      const b = vantageBudget(
        budget({
          periods: [
            { start_at: "2026-09-01", end_at: "2026-09-30", amount: "3" },
            { start_at: "2026-10-01", end_at: "2026-10-31", amount: "4" },
          ],
        }),
        TODAY,
      );
      expect([b?.startDate, b?.endDate, b?.limit]).toEqual(["2026-10-01", "2026-10-31", 4]);
    });

    it("is absent, every kit field null, when there are no periods", () => {
      const b = vantageBudget(budget({ periods: [], performance: [] }), TODAY);
      expect([b?.startDate, b?.endDate, b?.limit, b?.actualSpend]).toEqual([
        null,
        null,
        null,
        null,
      ]);
      expect(b?.periods).toEqual([]);
    });

    it("drops a period with no readable start", () => {
      const b = vantageBudget(
        budget({
          periods: [
            { end_at: "2026-12-31", amount: "9" },
            { start_at: "not a day", end_at: "2026-12-31", amount: "9" },
            { start_at: "2026-12-01", end_at: "bad", amount: "5" },
          ],
        }),
        TODAY,
      );
      expect(b?.periods).toEqual([{ startDate: "2026-12-01", endDate: null, amount: 5 }]);
      expect(b?.limit).toBe(5);
    });
  });

  it("takes actualSpend from the latest performance entry inside the period, in any order", () => {
    const b = vantageBudget(
      budget({
        performance: [
          { date: "2026-12-10", actual: "500.00", amount: "1234.50" },
          { date: "2027-01-02", actual: "1.00", amount: "1234.50" },
          { date: "2026-12-14T00:00:00Z", actual: "700.00", amount: "1234.50" },
          { date: "2026-11-30", actual: "999.00", amount: "1000.00" },
        ],
      }),
      TODAY,
    );
    expect(b?.actualSpend).toBe(700);
  });

  it("gives a null period when the cadence lacks its count or unit", () => {
    const b = vantageBudget(
      budget({
        period_cadence: { starts_at: "2026-01-01", interval_count: null, interval_unit: "month" },
      }),
      TODAY,
    );
    expect(b?.period).toBeNull();
    expect(vantageBudget(budget({ period_cadence: null }), TODAY)?.cadence).toBeNull();
  });

  it("is null without a token or a name", () => {
    expect(vantageBudget(budget({ token: undefined }), TODAY)).toBeNull();
    expect(vantageBudget(budget({ name: "" }), TODAY)).toBeNull();
    expect(vantageBudget(null, TODAY)).toBeNull();
    expect(vantageBudget("x", TODAY)).toBeNull();
  });
});
