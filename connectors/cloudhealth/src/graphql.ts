/**
 * Values written into a GraphQL document. CloudHealth does not publish the name of its budget input
 * type, so a budget cannot travel as a variable; it is written here, every string as a literal that
 * cannot end early.
 */

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

class GqlEnum {
  constructor(readonly name: string) {}
}

export type GqlValue =
  | string
  | number
  | boolean
  | GqlEnum
  | readonly GqlValue[]
  | { readonly [key: string]: GqlValue | undefined };

export function gqlEnum(name: string): GqlEnum {
  if (!NAME.test(name)) throw new Error("not a GraphQL enum value");
  return new GqlEnum(name);
}

function member([key, value]: [string, GqlValue | undefined]): string[] {
  if (!NAME.test(key)) throw new Error("not a GraphQL field name");
  return value === undefined ? [] : [`${key}: ${gqlLiteral(value)}`];
}

/** `value` as a GraphQL literal. A JSON string is a valid GraphQL string, escapes included. */
export function gqlLiteral(value: GqlValue): string {
  if (value instanceof GqlEnum) return value.name;
  if (typeof value === "number" && !Number.isFinite(value)) {
    throw new Error("not a GraphQL number");
  }
  if (typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(gqlLiteral).join(", ")}]`;
  return `{${Object.entries(value).flatMap(member).join(", ")}}`;
}
