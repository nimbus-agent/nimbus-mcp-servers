import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { captureTools } from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { registerVantageToolsWith } from "../src/tools.ts";

// The budget writes register through the consent kit, which builds them only once the mode is
// set: gateway mode, as the gateway spawns the connector.
beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
});

afterEach(() => {
  resetConnectorModeForTests();
});

/**
 * The four tools Vantage shipped before its budget tools, as they were on origin/main at 983e499
 * (connectors 0.30.1): name, description and input JSON Schema, which is what the gateway hashes
 * for an approval (V97). Any edit here suspends an approved tool, so this fixture is never
 * regenerated to make the test pass.
 */
const HERE = resolve(fileURLToPath(import.meta.url), "..");
const ORIGINAL = JSON.parse(readFileSync(resolve(HERE, "original-tools.json"), "utf8")) as {
  name: string;
  description: string;
  inputSchema: unknown;
}[];

describe("the four original Vantage tools", () => {
  it("keep their names, descriptions and input schemas byte for byte", () => {
    const tools = captureTools((server: never) =>
      registerVantageToolsWith(server, { now: () => 0, sleep: async () => undefined }),
    );
    expect(ORIGINAL.map((t) => t.name)).toEqual([
      "vantage_cost_list",
      "vantage_recommendation_list",
      "vantage_cost_get",
      "vantage_search",
    ]);
    for (const original of ORIGINAL) {
      const tool = tools.get(original.name);
      expect({
        name: tool.name,
        description: tool.description,
        inputSchema: z.toJSONSchema(tool.schema as z.ZodType, {
          unrepresentable: "any",
          io: "input",
        }),
      }).toEqual(original);
    }
  });
});
