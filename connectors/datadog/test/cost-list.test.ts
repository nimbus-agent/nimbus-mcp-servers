import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { type FetchStub, stubFetch } from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { bodyOf, configured, NOW, toolsAt, trace } from "./fixtures.ts";

const DAY = 86_400_000;
const DAY1 = Date.UTC(2026, 11, 1);
const DOLLAR = [{ family: "currency", name: "dollar", plural: "dollars", scale_factor: 1 }, null];

let http: FetchStub | undefined;

/** A timeseries reply: one series per entry of `groups`, `values` in the same order. */
function reply(times: unknown[], groups: string[][], values: unknown[][]): string {
  return JSON.stringify({
    data: {
      type: "timeseries_response",
      attributes: {
        series: groups.map((group_tags) => ({ group_tags, query_index: 0, unit: DOLLAR })),
        times,
        values,
      },
    },
  });
}

/** The window is 1 to 22 December unless `args` says otherwise. */
async function list(body: string, args: Record<string, unknown> = {}): Promise<unknown> {
  http?.restore();
  http = stubFetch(body);
  return configured(() =>
    toolsAt().callJson("datadog_cost_list", {
      metric: "aws.cost.amortized",
      sinceMs: DAY1,
      untilMs: NOW,
      ...args,
    }),
  );
}

const amounts = (answer: unknown): unknown[] =>
  (answer as { items: { amount: number }[] }).items.map((i) => i.amount);

beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
});

afterEach(() => {
  resetConnectorModeForTests();
  http?.restore();
  http = undefined;
});

describe("the request", () => {
  it("is one cloud_cost query over a week of whole days", async () => {
    await list(reply([], [], []), {
      sinceMs: undefined,
      untilMs: undefined,
      groupBy: ["service"],
      filters: { env: ["prod"] },
    });
    expect(trace(http as FetchStub)).toEqual(["POST /api/v2/query/timeseries"]);
    expect(bodyOf(http?.only)).toEqual({
      data: {
        type: "timeseries_request",
        attributes: {
          from: Date.UTC(2026, 11, 15),
          to: NOW,
          interval: DAY,
          queries: [
            {
              data_source: "cloud_cost",
              name: "cost",
              query: 'sum:aws.cost.amortized{(env:"prod")} by {service}.rollup(sum, daily)',
            },
          ],
          formulas: [{ formula: "cost" }],
        },
      },
    });
  });

  it("refuses a window over 92 days before asking", async () => {
    await expect(list("{}", { sinceMs: NOW - 93 * DAY, untilMs: NOW })).rejects.toThrow(
      "the window may not exceed 92 days",
    );
    expect(http?.calls).toHaveLength(0);
  });
});

describe("the rows", () => {
  const GROUPS = [["service:ec2"], ["service:s3"]];
  const VALUES = [
    [10, 11],
    [1, null],
  ];

  it("are one amount per day and group, a null point being no data", async () => {
    const answer = await list(reply([DAY1, DAY1 + DAY], GROUPS, VALUES), { groupBy: ["service"] });
    const row = (date: string, amount: number, value: string) => ({
      date,
      amount,
      currency: null,
      groups: [{ name: "tag:service", value }],
      attributes: { unit: "dollar" },
    });
    expect(answer).toEqual({
      items: [
        row("2026-12-01", 10, "ec2"),
        row("2026-12-02", 11, "ec2"),
        row("2026-12-01", 1, "s3"),
      ],
      nextCursor: null,
      skipped: 0,
      groupsLeftOut: 0,
      amountLeftOut: 0,
    });
  });

  it("are the same for times in seconds", async () => {
    const ms = await list(reply([DAY1, DAY1 + DAY], GROUPS, VALUES), { groupBy: ["service"] });
    const s = await list(reply([DAY1 / 1000, (DAY1 + DAY) / 1000], GROUPS, VALUES), {
      groupBy: ["service"],
    });
    expect(s).toEqual(ms);
  });

  it("say null for a tag the group lacks, and keep a value's own colons", async () => {
    const answer = await list(reply([DAY1, DAY1 + DAY], [["service:arn:aws:x"]], [[1, 1]]), {
      groupBy: ["team", "service"],
    });
    expect((answer as { items: { groups: unknown }[] }).items[0]?.groups).toEqual([
      { name: "tag:team", value: null },
      { name: "tag:service", value: "arn:aws:x" },
    ]);
  });

  it("find a group's tag whatever the case of its key", async () => {
    const answer = await list(reply([DAY1, DAY1 + DAY], [["team:X"]], [[1, 1]]), {
      groupBy: ["Team"],
    });
    expect((answer as { items: { groups: unknown }[] }).items[0]?.groups).toEqual([
      { name: "tag:Team", value: "X" },
    ]);
  });

  it("leave out a point at or after the end of the window", async () => {
    const answer = await list(reply([DAY1, DAY1 + DAY], [["a:b"]], [[1, 70]]), {
      sinceMs: DAY1,
      untilMs: DAY1 + DAY,
    });
    expect(amounts(answer)).toEqual([1]);
  });

  it("are none for an empty reply", async () => {
    expect(await list(reply([], [], []))).toMatchObject({ items: [], skipped: 0 });
  });

  it("count an unreadable amount and never total it", async () => {
    const answer = await list(reply([DAY1, DAY1 + DAY], [["a:b"]], [["bad", 5]]));
    expect(answer).toMatchObject({ skipped: 1 });
    expect(amounts(answer)).toEqual([5]);
  });
});

describe("the cut to the largest groups", () => {
  const TWO_DAYS = [DAY1, DAY1 + DAY];
  const cut = (values: unknown[][], groupLimit: number) =>
    list(
      reply(
        TWO_DAYS,
        values.map((_, i) => [`service:s${String(i)}`]),
        values,
      ),
      { groupBy: ["service"], groupLimit },
    );

  it("says how many groups it left out and what they add up to", async () => {
    const answer = await cut(
      [
        [1, 2],
        [10, 10],
        [5, 5],
      ],
      2,
    );
    expect(amounts(answer)).toEqual([10, 10, 5, 5]);
    expect(answer).toMatchObject({ groupsLeftOut: 1, amountLeftOut: 3 });
  });

  it("ranks a large credit above a small charge", async () => {
    const answer = await cut(
      [
        [1, 1],
        [-50, 0],
      ],
      1,
    );
    expect(amounts(answer)).toEqual([-50, 0]);
  });

  it("adds what it left out with its sign", async () => {
    const answer = await cut(
      [
        [100, 0],
        [5, 0],
        [-3, 0],
      ],
      1,
    );
    expect(answer).toMatchObject({ groupsLeftOut: 2, amountLeftOut: 2 });
  });

  it("gives no place to a group with no readable amount", async () => {
    const answer = await cut(
      [
        [null, null],
        ["bad", null],
        [1, 1],
      ],
      1,
    );
    expect(amounts(answer)).toEqual([1, 1]);
    expect(answer).toMatchObject({ groupsLeftOut: 0, amountLeftOut: 0, skipped: 1 });
  });
});

describe("a reply that is not daily", () => {
  it("refuses a point before the window, which may be a longer total", async () => {
    await expect(
      list(reply([DAY1 - 2 * DAY], [["a:b"]], [[70]]), { sinceMs: DAY1, untilMs: DAY1 + DAY }),
    ).rejects.toThrow("before the window");
  });

  it("says what to do when days are missing", async () => {
    await expect(
      list(reply([DAY1, DAY1 + 7 * DAY], [["a:b"]], [[1, 1]]), {
        sinceMs: DAY1,
        untilMs: DAY1 + 19 * DAY,
      }),
    ).rejects.toThrow("ask for one day at a time");
  });

  const NOT_DAILY = "Datadog's cost points are not one per UTC day";

  it.each([
    ["8-hour points", [DAY1, DAY1 + DAY / 3, DAY1 + (2 * DAY) / 3]],
    ["weekly points", [DAY1, DAY1 + 7 * DAY, DAY1 + 14 * DAY]],
    ["a repeated day", [DAY1, DAY1]],
    ["times out of order", [DAY1 + DAY, DAY1]],
    ["a time that is not a number", [DAY1, "x"]],
    ["a fractional time", [DAY1, DAY1 + DAY + 0.5]],
  ])("is refused: %s", async (_name, times) => {
    await expect(list(reply(times, [["a:b"]], [times.map(() => 1)]))).rejects.toThrow(NOT_DAILY);
  });

  it("is refused when one point covers several days", async () => {
    await expect(list(reply([DAY1], [["a:b"]], [[70]]))).rejects.toThrow("ask for one day");
  });

  it("is accepted as one point for one day", async () => {
    const answer = await list(reply([DAY1], [["a:b"]], [[7]]), {
      sinceMs: DAY1,
      untilMs: DAY1 + DAY,
    });
    expect(amounts(answer)).toEqual([7]);
  });
});

describe("a reply that does not add up", () => {
  it("is refused when it has more series than values", async () => {
    await expect(list(reply([DAY1, DAY1 + DAY], [["a:b"], ["a:c"]], [[1, 1]]))).rejects.toThrow(
      "Datadog's cost reply does not line up",
    );
  });

  it("is refused when a series has fewer values than times", async () => {
    await expect(list(reply([DAY1, DAY1 + DAY], [["a:b"]], [[1]]))).rejects.toThrow(
      "Datadog's cost reply does not line up",
    );
  });

  it("is refused when it reports an error on a 200", async () => {
    await expect(list(JSON.stringify({ errors: "query failed" }))).rejects.toThrow(
      "Datadog could not run the cost query: query failed",
    );
  });

  it("is refused without the expected keys, naming the endpoint", async () => {
    await expect(list("{}")).rejects.toThrow(
      "Datadog's reply to /api/v2/query/timeseries has no data.attributes.times list",
    );
  });
});
