/** Approved writes on one target run one after another, so a pre-state is what the write met. */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm } from "node:fs/promises";
import type { McpListResult } from "@nimbus-dev/sdk/connector-kit";
import { z } from "zod";

import { captureStandaloneTools } from "../scripts/connector-tool-harness.ts";
import { ok, restoreKitEnvAfterEach, tempAuditPath } from "../scripts/consent-kit-fixtures.ts";
import { resetConnectorModeForTests, setConnectorMode } from "./connector-mode.ts";
import { createWriteToolRegistrar } from "./consent-kit.ts";

restoreKitEnvAfterEach();

type Args = { id: string; to: string[] };

/** What the tools under test do; each test replaces what it needs. */
interface Behaviour {
  capture: (id: string) => Promise<Record<string, unknown>>;
  /** The write that records a pre-state. */
  destroy: (id: string) => Promise<McpListResult>;
  /** The write that records none, on the same kind of target. */
  touch: (id: string) => Promise<McpListResult>;
}

let log: string;
/** What the person answers. The client reads it at each prompt, so a test can change it. */
let answer: { action: "accept" | "decline"; content?: Record<string, unknown> };

beforeEach(async () => {
  resetConnectorModeForTests();
  setConnectorMode("standalone");
  log = await tempAuditPath();
  answer = { action: "accept", content: { confirm: true } };
  process.env["NIMBUS_MCP_AUDIT_LOG"] = log;
  process.env["NIMBUS_MCP_TEST_WRITE_SCOPE"] = "thing:a,thing:A,thing:b,thing:c,other:a";
});
afterEach(() => {
  resetConnectorModeForTests();
});

function toolsDoing(behaviour: Partial<Behaviour>) {
  const b: Behaviour = {
    capture: () => Promise.resolve({}),
    destroy: () => Promise.resolve(ok()),
    touch: () => Promise.resolve(ok()),
    ...behaviour,
  };
  const { tools } = captureStandaloneTools(
    (server: never) => {
      const register = createWriteToolRegistrar(server, {
        connector: "test",
        scopeEnv: "NIMBUS_MCP_TEST_WRITE_SCOPE",
        scopeKinds: ["thing", "other"],
      });
      const schema = z.object({ id: z.string() });
      const target = (kind: string) => (p: { id: string }) => ({ kind, value: p.id });
      const destroys = {
        mutates: "test.thing.delete",
        recoverable: false,
        capturePreState: (p: { id: string }) => b.capture(p.id),
      };
      register(
        "test_destroy",
        { ...destroys, scopeTargetOf: target("thing") },
        "Destroy.",
        schema,
        (p) => b.destroy(p.id),
      );
      register(
        "test_other_destroy",
        { ...destroys, scopeTargetOf: target("other") },
        "Destroy another kind.",
        schema,
        (p) => b.destroy(p.id),
      );
      register(
        "test_touch",
        { mutates: "test.thing.update", recoverable: true, scopeTargetOf: target("thing") },
        "Touch.",
        schema,
        (p) => b.touch(p.id),
      );
      register(
        "test_send",
        {
          mutates: "test.thing.send",
          recoverable: true,
          scopeTargetOf: (p: Args) => ({ kind: "thing", value: p.to[0] ?? "" }),
          scopeTargetsOf: (p: Args) => p.to.map((value) => ({ kind: "thing", value })),
        },
        "Send.",
        z.object({ id: z.string(), to: z.array(z.string()) }),
        (p) => b.touch(p.id),
      );
    },
    { elicitation: true, answer },
  );
  return tools;
}

/** A point a call stops at until the test lets it go on. */
function gate() {
  const { promise, resolve } = Promise.withResolvers<void>();
  return { wait: () => promise, open: resolve };
}

type Entry = { tool: string; outcome: string; detail: { preState?: unknown } };

async function entries(): Promise<Entry[]> {
  if (!existsSync(log)) return [];
  const lines = (await readFile(log, "utf8")).split("\n").filter((l) => l !== "");
  return lines.map((l) => (JSON.parse(l) as { entry: Entry }).entry);
}

/** Waits until `count` calls are approved, then long enough for a call that will not wait to run. */
async function approved(count: number): Promise<void> {
  while ((await entries()).filter((e) => e.outcome === "accepted").length < count) {
    await Bun.sleep(1);
  }
  await Bun.sleep(20);
}

describe("approved writes on one target", () => {
  test("record the state the write before them left", async () => {
    const hold = gate();
    let stored = "first";
    let held = false;
    const captured: string[] = [];
    const tools = toolsDoing({
      capture: () => {
        captured.push(stored);
        return Promise.resolve({ stored });
      },
      destroy: async () => {
        if (!held) {
          held = true;
          await hold.wait();
          stored = "second";
        }
        return ok();
      },
    });
    const both = [tools.call("test_destroy", { id: "a" }), tools.call("test_destroy", { id: "a" })];
    await approved(2);
    expect(captured).toEqual(["first"]);
    hold.open();
    await Promise.all(both);
    const done = (await entries()).filter((e) => e.outcome === "executed");
    expect(done.map((e) => e.detail.preState)).toEqual([{ stored: "first" }, { stored: "second" }]);
  });

  test("wait while an earlier one is still recording", async () => {
    const hold = gate();
    const started: string[] = [];
    const tools = toolsDoing({
      capture: async () => {
        started.push("capture");
        await hold.wait();
        return {};
      },
      touch: () => {
        started.push("touch");
        return Promise.resolve(ok());
      },
    });
    const first = tools.call("test_destroy", { id: "a" });
    await approved(1);
    const second = tools.call("test_touch", { id: "A" });
    await approved(2);
    expect(started).toEqual(["capture"]);
    hold.open();
    await Promise.all([first, second]);
    expect(started).toEqual(["capture", "touch"]);
  });

  test("wait for one that records nothing, too", async () => {
    const hold = gate();
    const captured: string[] = [];
    const tools = toolsDoing({
      capture: (id) => {
        captured.push(id);
        return Promise.resolve({});
      },
      touch: async () => {
        await hold.wait();
        return ok();
      },
    });
    const first = tools.call("test_touch", { id: "a" });
    await approved(1);
    const second = tools.call("test_destroy", { id: "a" });
    await approved(2);
    expect(captured).toEqual([]);
    hold.open();
    await Promise.all([first, second]);
    expect(captured).toEqual(["a"]);
  });

  test("run on after a handler or a capture that throws", async () => {
    const tools = toolsDoing({
      capture: () => Promise.reject(new Error("no read")),
      destroy: () => Promise.reject(new Error("no write")),
    });
    const failed = tools.call("test_destroy", { id: "a" }).catch(String);
    const next = tools.call("test_touch", { id: "a" });
    expect(await failed).toContain("no write");
    expect(await next).toEqual(ok());
    const failure = (await entries()).find((e) => e.outcome === "failed");
    expect(failure?.detail.preState).toEqual({ captureFailed: "no read" });
  });

  test.each([
    ["a success", () => Promise.resolve(ok())],
    ["a failure", () => Promise.reject(new Error("no write"))],
  ])("run on when the record of %s cannot be written", async (_name, outcome) => {
    const hold = gate();
    let touched = 0;
    const tools = toolsDoing({
      destroy: async () => {
        await hold.wait();
        // A directory in its place: nothing can be appended to the log any more.
        await rm(log);
        await mkdir(log);
        return outcome();
      },
      touch: () => {
        touched += 1;
        return Promise.resolve(ok());
      },
    });
    const both = [tools.call("test_destroy", { id: "a" }), tools.call("test_touch", { id: "a" })];
    await approved(2);
    expect(touched).toBe(0);
    hold.open();
    const [first] = await Promise.allSettled(both);
    expect(first?.status).toBe("rejected");
    expect(touched).toBe(1);
  });
});

describe("writes that need not wait", () => {
  test.each([
    ["another target", "test_destroy", { id: "b" }],
    ["the same value of another kind", "test_other_destroy", { id: "a" }],
  ])("%s runs at once", async (_name, tool, args) => {
    const hold = gate();
    let calls = 0;
    const tools = toolsDoing({
      destroy: async () => {
        calls += 1;
        if (calls === 1) await hold.wait();
        return ok();
      },
    });
    const first = tools.call("test_destroy", { id: "a" });
    await approved(1);
    expect(await tools.call(tool, args)).toEqual(ok());
    hold.open();
    await first;
  });

  test("a question and a refusal come at once while a write is held", async () => {
    process.env["NIMBUS_MCP_WRITE_BUDGET"] = "1";
    const hold = gate();
    const tools = toolsDoing({
      destroy: async () => {
        await hold.wait();
        return ok();
      },
    });
    const first = tools.call("test_destroy", { id: "a" });
    await approved(1);
    const refusal = async (id: string) => JSON.stringify(await tools.call("test_touch", { id }));
    expect(await refusal("z")).toContain("out of scope");
    expect(await refusal("a")).toContain("budget");
    hold.open();
    await first;
  });

  test("a declined call on a held target is answered at once", async () => {
    const hold = gate();
    const tools = toolsDoing({
      destroy: async () => {
        await hold.wait();
        return ok();
      },
    });
    const first = tools.call("test_destroy", { id: "a" });
    await approved(1);
    answer.action = "decline";
    expect(JSON.stringify(await tools.call("test_touch", { id: "a" }))).toContain("not approved");
    hold.open();
    await first;
  });
});

describe("a write on several targets", () => {
  test("waits for each of them, and two in opposite order both finish", async () => {
    const hold = gate();
    const ran: string[] = [];
    const tools = toolsDoing({
      touch: async (id) => {
        ran.push(id);
        if (id === "one") await hold.wait();
        return ok();
      },
    });
    const first = tools.call("test_send", { id: "one", to: ["a", "b"] });
    await approved(1);
    const second = tools.call("test_send", { id: "two", to: ["c", "b", "a"] });
    await approved(2);
    expect(ran).toEqual(["one"]);
    hold.open();
    await Promise.all([first, second]);
    expect(ran).toEqual(["one", "two"]);
  });

  test("keeps its place on every target while it waits for one", async () => {
    const hold = gate();
    const ran: string[] = [];
    const tools = toolsDoing({
      touch: async (id) => {
        ran.push(id);
        if (id === "holds a") await hold.wait();
        return ok();
      },
    });
    const calls = [tools.call("test_send", { id: "holds a", to: ["a"] })];
    await approved(1);
    calls.push(tools.call("test_send", { id: "waits for a", to: ["a", "b"] }));
    await approved(2);
    calls.push(tools.call("test_send", { id: "only b", to: ["b"] }));
    await approved(3);
    expect(ran).toEqual(["holds a"]);
    hold.open();
    await Promise.all(calls);
    expect(ran).toEqual(["holds a", "waits for a", "only b"]);
  });

  test("given one target twice does not wait for itself", async () => {
    const tools = toolsDoing({});
    expect(await tools.call("test_send", { id: "one", to: ["a", "A", "a"] })).toEqual(ok());
  });
});
