import { describe, expect, it } from "bun:test";
import { createTurns } from "./in-turn.ts";

describe("createTurns", () => {
  it("runs the calls for one key one after the other, and other keys at once", async () => {
    const inTurn = createTurns();
    const log: string[] = [];
    const step = (name: string) => async () => {
      log.push(`${name} starts`);
      await Bun.sleep(1);
      log.push(`${name} ends`);
      return name;
    };
    const all = [inTurn("a", step("a1")), inTurn("a", step("a2")), inTurn("b", step("b1"))];
    expect(await Promise.all(all)).toEqual(["a1", "a2", "b1"]);
    expect(log.indexOf("a2 starts")).toBeGreaterThan(log.indexOf("a1 ends"));
    expect(log.indexOf("b1 starts")).toBeLessThan(log.indexOf("a1 ends"));
  });

  it("is not held up by a call that failed", async () => {
    const inTurn = createTurns();
    const failed = inTurn("a", () => Promise.reject(new Error("bad")));
    const next = inTurn("a", () => Promise.resolve("ok"));
    await expect(failed).rejects.toThrow("bad");
    expect(await next).toBe("ok");
  });
});
