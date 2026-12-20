// The Nimbus gateway indexes cost series keyed by the dimension names and values these shapes carry,
// so a change to what the cost connectors return for the same vendor reply moves a user's stored cost
// history. `cost-shape-golden.json` is the raw vendor input and the 0.27 output the gateway's identity
// fixtures were proved against; this test reruns today's code over that input. A failure here is a
// series-identity change: it needs a gateway migration, not a regenerated golden.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { effectiveGroupBy, vantageCostRow } from "../connectors/vantage/src/cost-row.ts";
import { vantageRecommendation } from "../connectors/vantage/src/recommendation.ts";
import { allocationRows } from "../shared/k8s-allocation.ts";

interface Golden {
  vantageCost: {
    name: string;
    envGroupBy: string;
    reportToken: string;
    raw: Record<string, unknown>;
    newShape: unknown;
  }[];
  vantageRecommendation: { name: string; raw: Record<string, unknown>; newShape: unknown }[];
  k8sAllocation: {
    name: string;
    aggregate: "namespace" | "controller";
    reply: unknown;
    span: { startSec: number; endSec: number };
    newShape: unknown;
  }[];
}

const golden = JSON.parse(
  readFileSync(join(import.meta.dir, "cost-shape-golden.json"), "utf8"),
) as Golden;

/** What crosses the process boundary: the gateway reads the JSON, not the object. */
const wire = (v: unknown): unknown => JSON.parse(JSON.stringify(v ?? null));

describe("the cost shapes the gateway's series identities rest on", () => {
  test("the golden still holds every case the gateway's identity proof covers", () => {
    expect(golden.vantageCost.length).toBeGreaterThanOrEqual(17);
    expect(golden.vantageRecommendation.length).toBeGreaterThanOrEqual(4);
    expect(golden.k8sAllocation.length).toBeGreaterThanOrEqual(3);
  });

  for (const c of golden.vantageCost) {
    test(`vantage cost row: ${c.name}`, () => {
      expect(c.newShape).not.toBeNull();
      expect(wire(vantageCostRow(c.raw, effectiveGroupBy(c.envGroupBy, c.reportToken)))).toEqual(
        c.newShape,
      );
    });
  }

  for (const c of golden.vantageRecommendation) {
    test(`vantage recommendation: ${c.name}`, () => {
      expect(wire(vantageRecommendation(c.raw))).toEqual(c.newShape);
    });
  }

  for (const c of golden.k8sAllocation) {
    test(`kubernetes allocation row: ${c.name}`, () => {
      expect(c.newShape).not.toBeNull();
      expect(wire(allocationRows(c.reply, 0, 10, c.span, c.aggregate).items[0])).toEqual(
        c.newShape,
      );
    });
  }
});
