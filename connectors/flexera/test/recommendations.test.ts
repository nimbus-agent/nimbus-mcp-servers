import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { FetchStub, StubReply } from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import {
  bodyOf,
  call,
  calls,
  json,
  PERSON,
  queryOf,
  RAW_RECOMMENDATION,
  RECOMMENDATION_ID,
  RECOMMENDATIONS_URL,
  serve,
  standalone,
} from "./fixtures.ts";

const ALL = "status in ['active','snoozed','rejected','realized']";
const SHOWN = {
  id: RECOMMENDATION_ID,
  provider: "AWS",
  accountId: "123456789012",
  service: "AmazonEC2",
  resource: "vol-0abc",
  description: "Delete unused volume",
  type: "Usage Reduction",
  category: "Unused Volumes",
  saving: { amount: 41.5, period: "month", currency: null },
  resourcesAffected: null,
  createdAt: "2026-12-01T00:00:00Z",
  documentationUrl: null,
  status: "active",
  accountName: "prod",
  region: "us-east-1",
  resourceType: "gp3",
  billingCenterId: "bc-root",
  billingCenterName: "Company",
  snoozedUntil: null,
};

let http: FetchStub | undefined;
const page = (values: unknown[], extra: Record<string, unknown> = {}) =>
  json({ count: values.length, total: values.length, values, ...extra });
function answer(list: StubReply, put: StubReply = { status: 200, body: "" }): FetchStub {
  http?.restore();
  http = serve((req) => (req.method === "PUT" ? put : list));
  return http;
}
const lastQuery = (stub: FetchStub) => queryOf(calls(stub).pop());

beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
});
afterEach(() => {
  resetConnectorModeForTests();
  http?.restore();
  http = undefined;
});

describe("flexera_recommendation_list", () => {
  it("lists the active ones, largest saving first, without anything a person wrote", async () => {
    const stub = answer(page([RAW_RECOMMENDATION, { recommendation: "no id" }]));
    const listed = await call("flexera_recommendation_list");
    expect(listed).toEqual({ items: [SHOWN], nextCursor: null, skipped: 1, total: 2 });
    expect(JSON.stringify(listed)).not.toContain(PERSON);
    expect(calls(stub)[0]?.url).toStartWith(`${RECOMMENDATIONS_URL}/paged?`);
    expect(Object.fromEntries(lastQuery(stub))).toEqual({
      filter: "status in ['active']",
      orderBy: "savings desc",
      limit: "50",
    });
  });

  it("joins every filter with and", async () => {
    const stub = answer(page([]));
    await call("flexera_recommendation_list", {
      vendor: "AWS",
      type: "Rate Reduction",
      status: ["snoozed", "realized"],
      accountId: "123",
      billingCenterId: "bc-1",
      minSaving: 0.0000001,
      limit: 5,
    });
    expect(lastQuery(stub).get("filter")).toBe(
      "status in ['snoozed','realized'] and vendor eq 'AWS' and type eq 'Rate Reduction' and accountID eq '123' and billingCenterID in ['bc-1'] and savings ge 0.0000001",
    );
  });

  it("pages by the skipToken alone", async () => {
    const stub = answer(page([], { nextPage: "https://evil.test/x?limit=1&skipToken=a%2Bb" }));
    expect(await call("flexera_recommendation_list")).toMatchObject({ nextCursor: "a+b" });
    await call("flexera_recommendation_list", { cursor: "a+b" });
    expect(lastQuery(stub).get("skipToken")).toBe("a+b");
    expect(stub.calls.some((c) => c.url.includes("evil"))).toBe(false);
  });

  it("does not take a next page it cannot follow for the last one", async () => {
    answer(page([], { nextPage: "https://x.test/y" }));
    await expect(call("flexera_recommendation_list")).rejects.toThrow("next page");
    answer(json({ total: 0 }));
    await expect(call("flexera_recommendation_list")).rejects.toThrow("no list of recommendations");
  });

  it("shows no status as active and an unreadable saving as null", async () => {
    answer(page([{ ...RAW_RECOMMENDATION, status: undefined, savings: "41" }]));
    expect(await call("flexera_recommendation_list")).toMatchObject({
      items: [{ status: "active", saving: { amount: null } }],
    });
  });

  it.each(["a' or status eq 'x", "a\\", "a\nb"])("refuses %p in a filter", async (vendor) => {
    const stub = answer(page([]));
    await expect(call("flexera_recommendation_list", { vendor })).rejects.toThrow("no quote");
    expect(stub.calls).toHaveLength(0);
  });
});

describe("flexera_recommendation_get", () => {
  it("finds one by id, whatever its status", async () => {
    const stub = answer(page([RAW_RECOMMENDATION]));
    expect(
      await call("flexera_recommendation_get", { recommendationId: RECOMMENDATION_ID }),
    ).toEqual(SHOWN);
    expect(Object.fromEntries(lastQuery(stub))).toEqual({
      filter: `id eq '${RECOMMENDATION_ID}' and ${ALL}`,
      limit: "1",
    });
  });

  it.each([[[]], [[{ ...RAW_RECOMMENDATION, id: "other" }]]])(
    "is an error when the reply does not hold it: %p",
    async (values) => {
      answer(page(values));
      await expect(
        call("flexera_recommendation_get", { recommendationId: "inc_/sub/x" }),
      ).rejects.toThrow("no Flexera recommendation inc_/sub/x");
    },
  );
});

describe("flexera_recommendation_update", () => {
  const UPDATE = "flexera_recommendation_update";
  const id = { recommendationId: RECOMMENDATION_ID };

  it("sends the generation id it has just read", async () => {
    const stub = answer(page([{ ...RAW_RECOMMENDATION, generationId: "g2" }]));
    expect(
      await call(UPDATE, {
        ...id,
        status: "snoozed",
        snoozedUntil: "2027-01-31",
        reason: "after the freeze",
      }),
    ).toEqual({ ok: true, ...id, status: "snoozed", snoozedUntil: "2027-01-31" });
    const put = calls(stub).pop();
    expect(put).toMatchObject({ method: "PUT", url: `${RECOMMENDATIONS_URL}/updatestatus` });
    expect(bodyOf(put)).toEqual({
      id: RECOMMENDATION_ID,
      status: "snoozed",
      snoozedTargetDate: "2027-01-31",
      statusReason: "after the freeze",
      generationId: "g2",
    });
  });

  it("sends only id and status when that is all there is", async () => {
    const stub = answer(page([RAW_RECOMMENDATION]));
    expect(await call(UPDATE, { ...id, status: "rejected" })).toMatchObject({ snoozedUntil: null });
    expect(bodyOf(calls(stub).pop())).toEqual({ id: RECOMMENDATION_ID, status: "rejected" });
  });

  it.each([
    [{ status: "rejected", snoozedUntil: "2027-01-31" }, "only with status snoozed"],
    [{ status: "snoozed", snoozedUntil: "2026-12-22" }, "after today"],
    [{ status: "snoozed", snoozedUntil: "2027-02-30" }, "a day as YYYY-MM-DD"],
  ])("refuses %p before any request, in both modes", async (args, message) => {
    const stub = answer(page([RAW_RECOMMENDATION]));
    await expect(call(UPDATE, { ...id, ...args })).rejects.toThrow(message);
    expect(stub.calls).toHaveLength(0);
  });

  it("does not change a realized or unknown one", async () => {
    let stub = answer(page([{ ...RAW_RECOMMENDATION, status: "realized" }]));
    await expect(call(UPDATE, { ...id, status: "active" })).rejects.toThrow("is realized");
    expect(calls(stub).every((c) => c.method === "GET")).toBe(true);
    stub = answer(page([]));
    await expect(call(UPDATE, { ...id, status: "active" })).rejects.toThrow("no Flexera recommend");
    expect(calls(stub).every((c) => c.method === "GET")).toBe(true);
  });

  it("asks, records the earlier status without the reason text, then writes", async () => {
    resetConnectorModeForTests();
    setConnectorMode("standalone");
    answer(page([RAW_RECOMMENDATION]));
    const { answer: done, audit } = await standalone(
      `recommendation:${RECOMMENDATION_ID}`,
      UPDATE,
      {
        ...id,
        status: "rejected",
      },
    );
    expect(done).toMatchObject({ ok: true });
    const log = JSON.stringify(audit);
    expect(log).toContain('"status":"active"');
    expect(log).not.toContain(PERSON);
  });
});
