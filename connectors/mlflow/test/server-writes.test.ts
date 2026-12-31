import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { consentFakeServer, payloadOf, withEnv } from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import type { McpListResult, ZodObjectSchema } from "../../../shared/mcp-tool-kit.ts";
import { registerMlflowTools } from "../src/server.ts";

// These cases assert the TOOL SURFACE, not the consent gate. Gateway mode is the shape they were
// written against: the connector registers everything and executor.ts (I2) is the gate. Reset on
// BOTH sides — bun test runs many files in ONE process.
beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
});
afterEach(() => {
  resetConnectorModeForTests();
});

type Handler = (args: unknown) => Promise<McpListResult>;

function captureTools(): Map<string, Handler> {
  const tools = new Map<string, Handler>();
  registerMlflowTools(
    <T>(n: string, _d: string, _s: ZodObjectSchema<T>, h: (a: T) => Promise<McpListResult>) =>
      tools.set(n, h as Handler),
    consentFakeServer((n, h) => tools.set(n, h as Handler)),
  );
  return tools;
}

describe("mlflow write tools", () => {
  const origFetch = globalThis.fetch;
  let bodies: Record<string, unknown>[] = [];

  beforeEach(() => {
    bodies = [];
    process.env["MLFLOW_HOST"] = "https://mlflow.example.com";
    process.env["MLFLOW_TOKEN"] = "tok";
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return new Response(JSON.stringify({ model_version: { current_stage: "Production" } }), {
        status: 200,
      });
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
    delete process.env["MLFLOW_HOST"];
    delete process.env["MLFLOW_TOKEN"];
  });

  it("mlflow_model_promote sends stage=Production and archive_existing_versions=true by default", async () => {
    const out = payloadOf(
      await (captureTools().get("mlflow_model_promote") as Handler)({
        name: "ranker",
        version: "4",
      }),
    );
    expect(out["status"]).toBe("ok");
    expect(bodies[0]).toEqual({
      name: "ranker",
      version: "4",
      stage: "Production",
      archive_existing_versions: true,
    });
  });

  it("mlflow_model_promote honors archiveExisting:false override", async () => {
    await (captureTools().get("mlflow_model_promote") as Handler)({
      name: "ranker",
      version: "4",
      archiveExisting: false,
    });
    expect(bodies[0]?.["archive_existing_versions"]).toBe(false);
  });

  it("mlflow_model_transition_stage sends the caller stage", async () => {
    await (captureTools().get("mlflow_model_transition_stage") as Handler)({
      name: "ranker",
      version: "4",
      stage: "Staging",
    });
    expect(bodies[0]?.["stage"]).toBe("Staging");
    expect(bodies[0]?.["archive_existing_versions"]).toBe(false);
  });

  it("mlflow_model_promote throws on a non-2xx", async () => {
    globalThis.fetch = (async () =>
      new Response("forbidden", { status: 403 })) as unknown as typeof fetch;
    await expect(
      (captureTools().get("mlflow_model_promote") as Handler)({ name: "ranker", version: "4" }),
    ).rejects.toThrow(/403/);
  });
});

describe("an mlflow write that times out", () => {
  const origFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = origFetch;
  });

  it.each([
    ["mlflow_model_promote", { name: "ranker", version: "4" }],
    ["mlflow_model_transition_stage", { name: "ranker", version: "4", stage: "Staging" }],
  ])("%s says the change may have been applied", async (tool, args) => {
    globalThis.fetch = (async () => {
      throw new DOMException("The operation was aborted.", "AbortError");
    }) as unknown as typeof fetch;
    await withEnv({ MLFLOW_HOST: "https://mlflow.example.com", MLFLOW_TOKEN: "tok" }, async () => {
      await expect((captureTools().get(tool) as Handler)(args)).rejects.toThrow(
        "no answer in time; the change may have been applied, read it back before retrying",
      );
    });
  });
});
