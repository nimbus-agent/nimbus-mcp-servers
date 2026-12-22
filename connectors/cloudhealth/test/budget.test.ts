import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { FetchStub } from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { budgetPreState } from "../src/budget.ts";
import {
  BUDGET_ID,
  calls,
  configured,
  graphqlOf,
  RAW_BUDGET,
  stubGraphql,
  toolsAt,
} from "./fixtures.ts";

let http: FetchStub | undefined;

function call(tool: string, args: Record<string, unknown>, data: unknown): Promise<unknown> {
  http?.restore();
  http = stubGraphql(() => data);
  return configured(() => toolsAt().callJson(tool, args));
}

const sent = () => graphqlOf(http === undefined ? undefined : calls(http)[0]);

beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
});

afterEach(() => {
  resetConnectorModeForTests();
  http?.restore();
  http = undefined;
});

describe("cloudhealth_budget_list", () => {
  it("lists the budgets, counting what it cannot read", async () => {
    const first = { id: BUDGET_ID, name: "Platform", cloud: "AWS" };
    expect(await call("cloudhealth_budget_list", {}, { budgets: [first, { id: "x" }] })).toEqual({
      items: [first],
      skipped: 1,
    });
    expect(sent().query).toBe("query { budgets { id name cloud } }");
  });

  it("does not read a reply without a list as no budgets", async () => {
    await expect(call("cloudhealth_budget_list", {}, { budgets: null })).rejects.toThrow(
      "no list of budgets",
    );
  });
});

describe("cloudhealth_budget_get", () => {
  const get = (node: unknown, budgetId = BUDGET_ID) =>
    call("cloudhealth_budget_get", { budgetId }, { node });

  it("gives this month's limit over all groups, and never who made it", async () => {
    const answer = await get(RAW_BUDGET);
    expect(answer).toEqual({
      id: BUDGET_ID,
      name: "Platform",
      type: "CATEGORIZED",
      period: "MONTHLY",
      limit: 1200.5,
      unit: null,
      currency: null,
      actualSpend: null,
      forecastedSpend: null,
      startDate: "2026-01-01",
      endDate: "2026-12-31",
      cloud: "AWS",
      isActive: true,
      useAmortization: true,
      useRollover: false,
      fiscalStart: "2026-01",
      fiscalEnd: "2026-12",
      entries: RAW_BUDGET.data.map(({ period, ...rest }) => ({ month: period, ...rest })),
      entriesSkipped: 0,
    });
    expect(sent().variables).toEqual({ id: BUDGET_ID });
    expect(sent().query).not.toContain("createdBy");
  });

  it("does not guess a limit, a flag or a month", async () => {
    const data = [
      { period: "2026-12", amount: "5" },
      { period: "2026-13", amount: 5 },
    ];
    expect(await get({ ...RAW_BUDGET, data, useAmortization: null, fiscalEnd: "x" })).toMatchObject(
      {
        limit: null,
        useAmortization: null,
        endDate: null,
        fiscalEnd: null,
        entries: [
          { month: "2026-12", amount: null, perspectiveId: null, perspectiveGroupId: null },
        ],
        entriesSkipped: 1,
      },
    );
    expect(await get({ ...RAW_BUDGET, data: [] })).toMatchObject({ limit: null });
  });

  it.each<[string, unknown]>([
    ["nothing", null],
    ["another kind of object", { ...RAW_BUDGET, __typename: "Perspective" }],
    ["another budget", { ...RAW_BUDGET, id: BUDGET_ID.replace("5b3f", "5b3e") }],
  ])("refuses %s", async (_name, node) => {
    await expect(get(node)).rejects.toThrow(`no CloudHealth budget ${BUDGET_ID}`);
  });

  it.each([
    "crn:1:cost-anomaly/customer=1|service=x",
    "crn:1:perspective/5b3f39df-390b-4913-93f2-859dccd1cee9",
    `${BUDGET_ID}\n`,
    '") { delete }',
  ])("refuses the id %p before any request", async (id) => {
    await expect(get(RAW_BUDGET, id)).rejects.toThrow("a budget's CRN");
    expect(http?.calls).toHaveLength(0);
  });
});

describe("budgetPreState", () => {
  it("keeps what a restore needs, and no person", () => {
    const { __typename, createdBy, ...kept } = RAW_BUDGET;
    expect(budgetPreState(RAW_BUDGET)).toEqual(kept);
  });
});
