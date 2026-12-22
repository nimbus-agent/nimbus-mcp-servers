import { describe, expect, it } from "bun:test";
import {
  type CostRow,
  cliDay,
  cliEndDay,
  costWindow,
  currencyOrNull,
  finiteNumber,
  largestGroups,
  lastDayOfMonth,
  monthTotal,
  strictNumber,
  textOrNull,
  utcDay,
} from "./cost-kit.ts";

const DAY_MS = 86_400_000;

describe("strictNumber", () => {
  it("reads finite numbers and strict numeric strings", () => {
    expect(strictNumber(12.5)).toBe(12.5);
    expect(strictNumber("100.0")).toBe(100);
    expect(strictNumber(" 1e3 ")).toBe(1000);
    expect(strictNumber("-2.5")).toBe(-2.5);
  });

  it("refuses every other spelling", () => {
    for (const v of [
      "0x10",
      "Infinity",
      "",
      "1,000",
      null,
      undefined,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      {},
    ]) {
      expect(strictNumber(v)).toBeNull();
    }
  });
});

describe("finiteNumber", () => {
  it("reads finite numbers only", () => {
    expect(finiteNumber(7)).toBe(7);
    for (const v of ["12", "NaN", null, Number.NaN, Number.NEGATIVE_INFINITY]) {
      expect(finiteNumber(v)).toBeNull();
    }
  });
});

describe("utcDay", () => {
  it("gives the UTC day of a timestamp or date", () => {
    expect(utcDay("2023-06-05")).toBe("2023-06-05");
    expect(utcDay("2026-11-01T23:30:00-02:00")).toBe("2026-11-02");
  });

  it("refuses what does not parse", () => {
    expect(utcDay("not a date")).toBeNull();
    expect(utcDay(1_700_000_000_000)).toBeNull();
    expect(utcDay("")).toBeNull();
  });
});

describe("textOrNull", () => {
  it("keeps a non-empty string and refuses the rest", () => {
    expect(textOrNull("aws")).toBe("aws");
    expect(textOrNull("")).toBeNull();
    expect(textOrNull(3)).toBeNull();
  });
});

describe("currencyOrNull", () => {
  it("keeps three letters as written", () => {
    expect(currencyOrNull("usd")).toBe("usd");
    expect(currencyOrNull("EUR")).toBe("EUR");
  });

  it("refuses anything else", () => {
    expect(currencyOrNull("US$")).toBeNull();
    expect(currencyOrNull(null)).toBeNull();
  });
});

describe("costWindow", () => {
  const NOW = Date.UTC(2026, 11, 20, 15, 0);

  it("rounds the start back to UTC midnight and defaults the end to now", () => {
    expect(costWindow(Date.UTC(2026, 11, 1, 13, 45), undefined, NOW, { defaultDays: 7 })).toEqual({
      startMs: Date.UTC(2026, 11, 1),
      endMs: NOW,
    });
  });

  it("defaults the start to defaultDays before the end", () => {
    expect(costWindow(undefined, NOW, NOW, { defaultDays: 7 }).startMs).toBe(
      Date.UTC(2026, 11, 13),
    );
  });

  it("leaves the start open when defaultDays is null", () => {
    expect(costWindow(undefined, undefined, NOW, { defaultDays: null })).toEqual({
      startMs: null,
      endMs: NOW,
    });
  });

  it("refuses a reversed pair before rounding", () => {
    expect(() => costWindow(NOW, NOW - 1, NOW, { defaultDays: 7 })).toThrow(
      "untilMs must be after sinceMs",
    );
  });

  it("accepts the gateway's 45-day first sync at any time of day under a 62-day cap", () => {
    const until = Date.UTC(2026, 11, 20, 23, 59, 59);
    expect(() =>
      costWindow(until - 45 * DAY_MS, until, until, { defaultDays: 7, maxDays: 62 }),
    ).not.toThrow();
  });

  it("refuses a window over maxDays", () => {
    expect(() => costWindow(NOW - 63 * DAY_MS, NOW, NOW, { defaultDays: 7, maxDays: 62 })).toThrow(
      "the window may not exceed 62 days",
    );
  });

  it("has no cap when maxDays is absent", () => {
    expect(() => costWindow(NOW - 400 * DAY_MS, NOW, NOW, { defaultDays: 7 })).not.toThrow();
  });
});

describe("cliDay and cliEndDay", () => {
  it("cliDay is the UTC day of an instant", () => {
    expect(cliDay(Date.UTC(2026, 11, 21, 15))).toBe("2026-12-21");
  });

  it("cliEndDay is the instant's day at midnight, else the next day (an exclusive end)", () => {
    expect(cliEndDay(Date.UTC(2026, 11, 21))).toBe("2026-12-21");
    expect(cliEndDay(Date.UTC(2026, 11, 21, 0, 0, 0, 1))).toBe("2026-12-22");
    expect(cliEndDay(Date.UTC(2026, 11, 31, 23))).toBe("2027-01-01");
  });
});

describe("largestGroups", () => {
  const rows = (...amounts: number[]): CostRow[] =>
    amounts.map((amount) => ({ date: "2026-12-01", amount, currency: null, groups: [] }));

  it("keeps the largest by absolute total, and says what the rest add up to", () => {
    const small = rows(1, 2);
    const credit = rows(-50);
    const big = rows(20, 20);
    expect(largestGroups([small, [], credit, big], 2)).toEqual({
      items: [...credit, ...big],
      groupsLeftOut: 1,
      amountLeftOut: 3,
    });
    expect(largestGroups([small, credit], 1).amountLeftOut).toBe(3);
    expect(largestGroups([big, rows(-5)], 1).amountLeftOut).toBe(-5);
  });

  it("leaves nothing out below the limit, and does not count a group without rows", () => {
    expect(largestGroups([rows(1), []], 1)).toEqual({
      items: rows(1),
      groupsLeftOut: 0,
      amountLeftOut: 0,
    });
  });
});

describe("monthTotal and lastDayOfMonth", () => {
  const entries = [
    { month: "2026-12", amount: 1.5 },
    { month: "2026-12", amount: 2 },
    { month: "2026-11", amount: null },
  ];

  it("adds up a month, and does not guess one that is absent or unreadable", () => {
    expect(monthTotal(entries, "2026-12")).toBe(3.5);
    expect(monthTotal(entries, "2026-11")).toBeNull();
    expect(monthTotal(entries, "2026-10")).toBeNull();
  });

  it("knows a leap year", () => {
    expect(lastDayOfMonth("2028-02")).toBe("2028-02-29");
    expect(lastDayOfMonth("2026-12")).toBe("2026-12-31");
  });
});
