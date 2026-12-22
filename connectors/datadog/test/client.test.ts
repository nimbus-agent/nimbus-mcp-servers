import { afterEach, describe, expect, it } from "bun:test";
import { datadogClient } from "../src/client.ts";
import { configured } from "./fixtures.ts";

const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
});

/** Whether the request `run` makes can be cut off: it carries an abort signal. */
async function hasTimeout(run: () => Promise<unknown>): Promise<boolean> {
  let signal: AbortSignal | null | undefined;
  globalThis.fetch = ((_url: string, init?: RequestInit) => {
    signal = init?.signal;
    return Promise.resolve(new Response("{}"));
  }) as unknown as typeof fetch;
  await configured(run);
  return signal instanceof AbortSignal;
}

describe("a server that stops answering", () => {
  it("fails a read, sent as a GET or as a POST", async () => {
    expect(await hasTimeout(() => datadogClient().get("/x"))).toBe(true);
    expect(await hasTimeout(() => datadogClient().post("/x", {}))).toBe(true);
  });

  it("does not cut a write off halfway, which would hide whether it was applied", async () => {
    expect(await hasTimeout(() => datadogClient().send("PUT", "/x", {}))).toBe(false);
  });
});
