import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { captureTools } from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { registerKubecostTools } from "../src/tools.ts";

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
 * The one tool Kubecost shipped before its budget tools, as it was on origin/main at 00c5351
 * (connectors 0.31.0): name, description and input JSON Schema, which is what the gateway hashes
 * for an approval (V97). Any edit here suspends an approved tool, so this fixture is never
 * regenerated to make the test pass.
 */
const HERE = resolve(fileURLToPath(import.meta.url), "..");
const ORIGINAL = JSON.parse(readFileSync(resolve(HERE, "original-tools.json"), "utf8")) as {
  name: string;
  description: string;
  inputSchema: unknown;
}[];

describe("the original Kubecost tool", () => {
  it("keeps its name, description and input schema byte for byte", () => {
    const tools = captureTools((server: never) => registerKubecostTools(server));
    expect(ORIGINAL.map((t) => t.name)).toEqual(["kubecost_allocation_list"]);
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
