import { describe, expect, test } from "bun:test";
import { withEnv } from "../scripts/connector-tool-harness.ts";
import { requireAllProcessEnv } from "./require-env.ts";

const NAMES = ["NIMBUS_TEST_ENV_A", "NIMBUS_TEST_ENV_B", "NIMBUS_TEST_ENV_C"] as const;

describe("requireAllProcessEnv", () => {
  test("returns every value, keyed by its name", async () => {
    await withEnv(
      { NIMBUS_TEST_ENV_A: "a", NIMBUS_TEST_ENV_B: "b", NIMBUS_TEST_ENV_C: "c" },
      async () => {
        expect(requireAllProcessEnv(NAMES)).toEqual({
          NIMBUS_TEST_ENV_A: "a",
          NIMBUS_TEST_ENV_B: "b",
          NIMBUS_TEST_ENV_C: "c",
        });
      },
    );
  });

  test("names every missing variable in the one error, an empty one included", async () => {
    await withEnv(
      { NIMBUS_TEST_ENV_A: undefined, NIMBUS_TEST_ENV_B: "", NIMBUS_TEST_ENV_C: undefined },
      async () => {
        expect(() => requireAllProcessEnv(NAMES)).toThrow(
          "NIMBUS_TEST_ENV_A, NIMBUS_TEST_ENV_B and NIMBUS_TEST_ENV_C are not set",
        );
      },
    );
    await withEnv(
      { NIMBUS_TEST_ENV_A: "a", NIMBUS_TEST_ENV_B: undefined, NIMBUS_TEST_ENV_C: undefined },
      async () => {
        expect(() => requireAllProcessEnv(NAMES)).toThrow(
          "NIMBUS_TEST_ENV_B and NIMBUS_TEST_ENV_C are not set",
        );
      },
    );
  });

  test("keeps the wording of a single missing variable", async () => {
    await withEnv(
      { NIMBUS_TEST_ENV_A: "a", NIMBUS_TEST_ENV_B: "b", NIMBUS_TEST_ENV_C: undefined },
      async () => {
        expect(() => requireAllProcessEnv(NAMES)).toThrow(/^NIMBUS_TEST_ENV_C is not set$/);
      },
    );
  });

  test("asks for nothing when given no name", () => {
    expect(requireAllProcessEnv([])).toEqual({});
  });
});
