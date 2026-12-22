/**
 * The ORDER of the standalone consent steps. Each case sets up a call that several steps would
 * refuse, and pins which one answers; the last follows an approved write through every step.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { z } from "zod";

import {
  type FakeServer,
  ok,
  restoreKitEnvAfterEach,
  serverWith,
  tempAuditPath,
} from "../scripts/consent-kit-fixtures.ts";
import { resetConnectorModeForTests, setConnectorMode } from "./connector-mode.ts";
import { createWriteToolRegistrar } from "./consent-kit.ts";
import { WRITE_BUDGET_ENV } from "./write-budget.ts";

restoreKitEnvAfterEach();

beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("standalone");
});
afterEach(() => {
  resetConnectorModeForTests();
});

type Setup = {
  readonly budget: string;
  readonly canPrompt: boolean;
  readonly refusal?: string;
};

/**
 * One write tool whose every step appends to `trace`: its own callbacks, the prompt, the record
 * sent after each audit entry, and the moment it leaves the listing.
 */
async function traced(setup: Setup) {
  const trace: string[] = [];
  const log = await tempAuditPath();
  process.env["NIMBUS_MCP_TEST_WRITE_SCOPE"] = "repo:acme/api";
  process.env["NIMBUS_MCP_AUDIT_LOG"] = log;
  process.env[WRITE_BUDGET_ENV] = setup.budget;
  const srv: FakeServer = serverWith(
    () => {
      trace.push("prompt");
      return Promise.resolve({ action: "accept", content: { confirm: true } });
    },
    setup.canPrompt ? { elicitation: {} } : {},
  );
  srv.onUnregister = () => {
    trace.push("unlisted");
  };
  createWriteToolRegistrar(srv, {
    connector: "github",
    scopeEnv: "NIMBUS_MCP_TEST_WRITE_SCOPE",
    scopeKinds: ["repo"],
    notify: (_tool, outcome) => {
      trace.push(`record:${outcome}`);
    },
  })(
    "github_branch_delete",
    {
      mutates: "repo.branch.delete",
      recoverable: false,
      refuseBefore: () => {
        trace.push("refuseBefore");
        return setup.refusal;
      },
      scopeTargetOf: (a: { branch: string }) => ({ kind: "repo", value: a.branch }),
      scopeTargetsOf: (a: { branch: string }) => {
        trace.push("scope");
        return [{ kind: "repo", value: a.branch }];
      },
      capturePreState: () => {
        trace.push("capturePreState");
        return Promise.resolve({ sha: "abc" });
      },
    },
    "Delete a branch.",
    z.object({ branch: z.string() }),
    async () => {
      trace.push("handler");
      return ok();
    },
  );
  const call = srv.captured;
  if (call === undefined) throw new Error("tool was not registered");
  const reasons = async (): Promise<unknown[]> =>
    (await readFile(log, "utf8"))
      .trimEnd()
      .split("\n")
      .map(
        (l) => (JSON.parse(l) as { entry: { detail: { reason?: string } } }).entry.detail.reason,
      );
  return { call, trace, reasons };
}

const OUTSIDE = { branch: "acme/other" };
const INSIDE = { branch: "acme/api" };

describe("the order of the consent steps", () => {
  test("refuseBefore answers before scope, the client's capability and the budget", async () => {
    const k = await traced({ budget: "0", canPrompt: false, refusal: "never allowed" });
    await k.call(OUTSIDE);
    expect(await k.reasons()).toEqual(["never allowed"]);
    expect(k.trace.filter((step) => step !== "unlisted")).toEqual([
      "refuseBefore",
      "record:refused",
    ]);
  });

  test("scope answers before the client's capability and the budget", async () => {
    const k = await traced({ budget: "0", canPrompt: false });
    await k.call(OUTSIDE);
    expect(await k.reasons()).toEqual(["out of scope"]);
  });

  test("the client's capability answers before the budget", async () => {
    const k = await traced({ budget: "0", canPrompt: false });
    await k.call(INSIDE);
    expect(await k.reasons()).toEqual(["client cannot prompt"]);
  });

  test("the budget answers before anyone is asked", async () => {
    const k = await traced({ budget: "0", canPrompt: true });
    await k.call(INSIDE);
    expect(await k.reasons()).toEqual(["budget exhausted"]);
    expect(k.trace).not.toContain("prompt");
  });

  test("an approved write: ask, check again, spend, capture, mutate, record", async () => {
    const k = await traced({ budget: "1", canPrompt: true });
    await k.call(INSIDE);
    expect(k.trace).toEqual([
      "refuseBefore",
      "scope",
      "record:requested",
      "prompt",
      "record:accepted",
      "refuseBefore",
      "scope",
      "unlisted",
      "capturePreState",
      "handler",
      "record:executed",
    ]);
  });
});
