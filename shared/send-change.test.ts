import { describe, expect, it } from "bun:test";
import { caught } from "../scripts/connector-tool-harness.ts";
import {
  jsonOrUndefined,
  mayHaveApplied,
  orMayHaveApplied,
  readBack,
  sendChange,
} from "./send-change.ts";

const refusal = (status: number, text: string) => `Acme ${String(status)} ${text}`;
const answer = (status: number, body = "why") =>
  sendChange("close", async () => new Response(body, { status }), refusal);

describe("sendChange", () => {
  it("gives the reply text of a 2xx", async () => {
    expect(await answer(200, "ok")).toBe("ok");
    expect(await answer(299, "")).toBe("");
  });

  it("says a 4xx was not applied", async () => {
    for (const status of [400, 404, 429, 499]) {
      await expect(answer(status)).rejects.toThrow(
        `Acme ${String(status)} why; the close was not applied`,
      );
    }
  });

  it("says a 5xx or a request that failed may have been applied", async () => {
    await expect(answer(500)).rejects.toThrow(
      "Acme 500 why; the close may have been applied, read it back before retrying",
    );
    await expect(
      sendChange("close", () => Promise.reject(new Error("timed out")), refusal),
    ).rejects.toThrow("timed out; the close may have been applied, read it back before retrying");
  });
});

it("readBack reports a failed read instead of throwing it", async () => {
  expect(await readBack(async () => 1)).toEqual({ after: 1 });
  expect(await readBack(() => Promise.reject(new Error("gone")))).toEqual({ confirmError: "gone" });
});

it("jsonOrUndefined gives undefined for text that is not JSON", () => {
  expect(jsonOrUndefined('{"a":1}')).toEqual({ a: 1 });
  expect(jsonOrUndefined("<html>")).toBeUndefined();
});

describe("orMayHaveApplied", () => {
  const SENTENCE = "the change may have been applied, read it back before retrying";

  it.each(["AbortError", "TimeoutError"])(
    "says so after a %s, and keeps the cause",
    async (name) => {
      const timeout = new DOMException("The operation was aborted.", name);
      const err = await caught(orMayHaveApplied("Acme POST /x", () => Promise.reject(timeout)));
      expect(err.message).toBe(`Acme POST /x: no answer in time; ${SENTENCE}`);
      expect(err.cause).toBe(timeout);
    },
  );

  it("passes any other failure, and a result, as it is", async () => {
    const refused = new Error("Acme 403: no");
    expect(await caught(orMayHaveApplied("Acme", () => Promise.reject(refused)))).toBe(refused);
    expect(await orMayHaveApplied("Acme", async () => 7)).toBe(7);
  });

  it("mayHaveApplied names the change", () => {
    expect(mayHaveApplied()).toBe(SENTENCE);
    expect(mayHaveApplied("resolve")).toBe(SENTENCE.replace("change", "resolve"));
  });
});
