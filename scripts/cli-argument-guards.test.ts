/**
 * No caller-supplied value reaches a spawned CLI's argv unchecked.
 *
 * Swept, not listed: every connector that spawns a CLI is found from its imports, every tool it
 * registers is called, and every string argument is tried with values each CLI would misread. For
 * each tool the sweep first calls it with ordinary values and records which argument reached which
 * CLI's argv — so a refusal below is measured against an argument known to arrive, and cannot pass
 * because the argument was never used. Then, one argument at a time:
 *
 *  - an argument that reached argv must be REFUSED by the tool's own schema, with nothing spawned,
 *    for a value starting with `-` (read as a flag: `--kubeconfig=<path>` as a pod name runs that
 *    kubeconfig's exec plugin), one with a control character, one over 1024 characters, and — for
 *    the CLI it reached — a value `aws` would replace by a file or URL (`file://`, `fileb://`,
 *    `http(s)://`, shorthand `@=`) or one `az` would replace by a file (`@<path>`, `=@`). The
 *    schema, because that refusal comes before anything else a call does, a consent prompt
 *    included: a check in the handler would let the owner be asked to approve a call bound to fail;
 *  - an argument that did not reach argv may be anything, and must still not reach argv.
 *
 * Found unchecked by this sweep and fixed with it: kubectl positionals in kubernetes and gcp, the
 * gcloud positionals in gcp, every azure argument, and every aws and iac one.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { z } from "zod";
import { resetConnectorModeForTests, setConnectorMode } from "../shared/connector-mode.ts";
import { mcpJsonResult } from "../shared/mcp-tool-kit.ts";
import type { ZodToolRegistrar } from "../shared/run-read-only-mcp-connector.ts";
import { spawningConnectors } from "./cli-argument-guards/imports.ts";
import {
  ALLOWED,
  BOUND_TO_STATE,
  clisCarrying,
  fieldViolations,
  HTTPS_ONLY,
  registrarOf,
  removeSweepKubeconfig,
  run,
  sweepArgs,
} from "./cli-argument-guards/sweep.ts";
import { captureTools } from "./connector-tool-harness.ts";
import type { ParsableSchema } from "./tool-arg-fixture.ts";

/**
 * The connectors this sweep must find. Pinned so that a broken discovery fails here rather than
 * sweeping nothing; a twelfth connector that spawns a CLI is swept the day it lands and then
 * fails this list until it is added to it.
 */
const EXPECTED_SPAWNING = [
  "athena",
  "aws",
  "azure",
  "bigquery",
  "cloud-logging",
  "cloudwatch",
  "gcp",
  "iac",
  "kubernetes",
  "sagemaker",
  "vertex-ai",
];
afterAll(removeSweepKubeconfig);

describe("caller-supplied CLI arguments", () => {
  const ids = spawningConnectors();

  test("are swept in every connector that spawns a CLI", () => {
    expect(ids).toEqual(EXPECTED_SPAWNING);
  });

  test("every BOUND_TO_STATE tool is still registered by a swept connector", async () => {
    // An entry for a renamed or removed tool would exempt nothing and say nothing; it is stale.
    resetConnectorModeForTests();
    setConnectorMode("gateway");
    try {
      const registered = new Set<string>();
      for (const id of ids) {
        for (const name of captureTools(await registrarOf(id)).names()) registered.add(name);
      }
      expect([...BOUND_TO_STATE.keys()].filter((name) => !registered.has(name))).toEqual([]);
      expect([...HTTPS_ONLY].filter((name) => !registered.has(name))).toEqual([]);
    } finally {
      resetConnectorModeForTests();
    }
  });

  test("a value that a scratch folder's random name happens to spell did not reach argv", () => {
    const argv = [["aws", "--subscribers", "file:///tmp/nimbus-aws-cost-xUSDyz/s.json"]];
    expect(clisCarrying(argv, "USD")).toEqual([]);
    expect(clisCarrying(argv, "s.json")).toEqual(["aws"]);
    expect(clisCarrying([["aws", "--unit", "USD"]], "USD")).toEqual(["aws"]);
  });

  // aws, sweeping every argument of every tool, took 2.3 s to 5.9 s on the Windows runner, so
  // Bun's 5 s default failed it by runner speed alone. kubernetes passed 30 s on a machine running
  // other suites at the same time.
  const SWEEP_TIMEOUT_MS = 120_000;
  for (const id of ids) {
    test(
      `${id}: no tool hands its CLI an unchecked value`,
      async () => {
        resetConnectorModeForTests();
        setConnectorMode("gateway");
        try {
          const tools = captureTools(await registrarOf(id));
          const violations: string[] = [];
          const allowedUsed = new Set<(typeof ALLOWED)[number]>();
          for (const name of tools.names()) {
            const args = sweepArgs(name, tools.get(name).schema as ParsableSchema);
            const bound = BOUND_TO_STATE.get(name);
            if (bound !== undefined) {
              // A mapped field the tool no longer has would quietly stop being swept as bound.
              for (const field of Object.keys(bound)) {
                if (!(field in args))
                  violations.push(`stale BOUND_TO_STATE field: ${name}.${field}`);
              }
              for (const [field, value] of Object.entries(args)) {
                if (typeof value === "string") {
                  const cli = bound[field];
                  violations.push(
                    ...(await fieldViolations(
                      tools,
                      name,
                      args,
                      field,
                      cli === undefined ? [] : [cli],
                      allowedUsed,
                    )),
                  );
                }
              }
              continue;
            }
            if (HTTPS_ONLY.has(name)) {
              const ordinary = await run(tools, name, args);
              for (const [field, value] of Object.entries(args)) {
                if (typeof value !== "string") continue;
                const reached = clisCarrying(ordinary.argv, value);
                if (reached.length > 0) {
                  violations.push(
                    `${name}.${field}: reached ${reached.join(", ")}, so it is not HTTPS-only`,
                  );
                }
                violations.push(
                  ...(await fieldViolations(tools, name, args, field, [], allowedUsed)),
                );
              }
              continue;
            }
            const baseline = await run(tools, name, args);
            if (baseline.refused || baseline.argv.length === 0) {
              violations.push(`${name}: ordinary arguments did not reach a CLI`);
              continue;
            }
            for (const [field, value] of Object.entries(args)) {
              if (typeof value === "string") {
                const clis = clisCarrying(baseline.argv, value);
                violations.push(
                  ...(await fieldViolations(tools, name, args, field, clis, allowedUsed)),
                );
              }
            }
          }
          for (const allowed of ALLOWED) {
            if (tools.names().includes(allowed.tool) && !allowedUsed.has(allowed)) {
              violations.push(
                `stale allowance: ${allowed.tool}.${allowed.field} no longer reaches argv`,
              );
            }
          }
          expect(violations).toEqual([]);
        } finally {
          resetConnectorModeForTests();
        }
      },
      SWEEP_TIMEOUT_MS,
    );
  }
});

// The sweep above passes on a clean tree, so each way it can fail is shown on a made-up tool.
describe("what the sweep reports", () => {
  const anyText = z.object({ pod: z.string() });

  /** What the sweep says of `pod` in a made-up tool whose ordinary value reaches kubectl. */
  function violations(schema: z.ZodType, handle: (pod: string) => void): Promise<string[]> {
    const tools = captureTools((reg: ZodToolRegistrar) =>
      reg("made_up_get", "A made-up tool.", schema, async (args) => {
        handle((args as { pod: string }).pod);
        return mcpJsonResult({});
      }),
    );
    return fieldViolations(tools, "made_up_get", { pod: "web" }, "pod", ["kubectl"], new Set());
  }

  const each = (problem: string): string[] =>
    ["flag", "flag", "control", "length"].map(
      (kind) => `made_up_get.pod: a ${kind} value ${problem}`,
    );

  test("a hostile value that reaches the CLI", async () => {
    const found = await violations(anyText, (pod) => {
      Bun.spawn(["kubectl", "get", pod]);
    });
    expect(found).toEqual(each("reached kubectl"));
  });

  test("a hostile value that is dropped while the CLI still runs", async () => {
    const found = await violations(anyText, () => {
      Bun.spawn(["kubectl", "get", "pods"]);
    });
    expect(found).toEqual(each("was not refused before every spawn"));
  });

  test("a hostile value that only the handler refuses, after the schema accepted it", async () => {
    const found = await violations(anyText, () => {
      throw new Error("refused late");
    });
    expect(found).toEqual(each("was refused after its schema accepted it"));
  });

  test("nothing, when the schema refuses every hostile value", async () => {
    const found = await violations(
      z.object({
        pod: z
          .string()
          .regex(/^[a-z]+$/)
          .max(253),
      }),
      (pod) => {
        Bun.spawn(["kubectl", "get", pod]);
      },
    );
    expect(found).toEqual([]);
  });

  test("a tool no generic arguments satisfy, rather than skipping it", () => {
    const schema = z.object({ ticket: z.string().regex(/^JIRA-\d{4}$/) });
    expect(() => sweepArgs("made_up_get", schema as unknown as ParsableSchema)).toThrow(
      "made_up_get: no generic arguments satisfy its schema",
    );
  });

  // Workday's tools.ts holds only its tool names; its registrar is in server.ts.
  test("a connector whose tools.ts has no registrar, rather than sweeping nothing", async () => {
    await expect(registrarOf("workday")).rejects.toThrow(
      "workday: no register…Tools export in src/tools.ts",
    );
  });
});
