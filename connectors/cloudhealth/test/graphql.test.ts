import { describe, expect, it } from "bun:test";
import { gqlEnum, gqlLiteral } from "../src/graphql.ts";

describe("gqlLiteral", () => {
  it("writes each kind of value, and leaves out what is undefined", () => {
    const value = {
      a: "é\n",
      n: 1.5,
      b: true,
      e: gqlEnum("AWS"),
      l: [{ k: 1 }, "x"],
      skip: undefined,
    };
    expect(gqlLiteral(value)).toBe('{a: "é\\n", n: 1.5, b: true, e: AWS, l: [{k: 1}, "x"]}');
  });

  it("keeps a string that looks like GraphQL a string", () => {
    expect(gqlLiteral({ name: 'x", isActive: false, name: "y' })).toBe(
      '{name: "x\\", isActive: false, name: \\"y"}',
    );
  });

  it.each([
    ["an enum", () => gqlEnum("AWS) {")],
    ["a key", () => gqlLiteral({ "a b": 1 })],
    ["a number", () => gqlLiteral(Number.NaN)],
  ])("refuses %s that is not one", (_name, make) => {
    expect(make).toThrow("not a GraphQL");
  });
});
