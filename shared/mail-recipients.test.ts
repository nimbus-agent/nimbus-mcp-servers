import { describe, expect, test } from "bun:test";

import { recipientScopeTargets } from "./mail-recipients.ts";

const values = (args: Parameters<typeof recipientScopeTargets>[0]): string[] =>
  recipientScopeTargets(args).map((t) => {
    expect(t.kind).toBe("recipient");
    return t.value;
  });

describe("recipientScopeTargets", () => {
  test("one recipient is one target, as the whole-`to` check gave", () => {
    expect(values({ to: "ada@example.com" })).toEqual(["ada@example.com"]);
  });

  test("every address in to, cc and bcc is its own target, in order", () => {
    expect(
      values({
        to: "ada@example.com, bob@example.com",
        cc: "cy@example.org",
        bcc: "dee@example.net,  ,eve@example.net",
      }),
    ).toEqual([
      "ada@example.com",
      "bob@example.com",
      "cy@example.org",
      "dee@example.net",
      "eve@example.net",
    ]);
  });

  test("a display name is dropped and the address inside <> is what is checked", () => {
    expect(
      values({ to: '"Lovelace, Ada" <ada@example.com>', cc: "Bob <bob@example.com>" }),
    ).toEqual(["ada@example.com", "bob@example.com"]);
  });

  test("an empty or absent cc and bcc add nothing", () => {
    expect(values({ to: "ada@example.com", cc: "", bcc: undefined })).toEqual(["ada@example.com"]);
  });

  test("a field that names no address is checked as written, so it can only pass if scoped verbatim", () => {
    // Never 'nothing to check': a cc of 'undisclosed-recipients:;' or a bare name must not vanish.
    expect(values({ to: "ada@example.com", cc: "undisclosed-recipients:;" })).toEqual([
      "ada@example.com",
      "undisclosed-recipients:;",
    ]);
  });

  test("an entry the parser cannot read is checked as written, never dropped beside a readable one", () => {
    // A quoted local part is a real address to a mail server; dropping it would let it ride along
    // with an in-scope recipient.
    expect(values({ to: 'ada@example.com, "x"@evil.example' })).toEqual([
      "ada@example.com",
      '"x"@evil.example',
    ]);
    expect(values({ to: "ada@example.com", cc: "bob@example.com; eve@evil.example" })).toEqual([
      "ada@example.com",
      "bob@example.com; eve@evil.example",
    ]);
    expect(values({ to: "ada@example.com eve@evil.example" })).toEqual([
      "ada@example.com eve@evil.example",
    ]);
    expect(values({ to: "Ada <ada@example.com> <eve@evil.example>" })).toEqual([
      "Ada <ada@example.com> <eve@evil.example>",
    ]);
  });

  test("a comma inside a quoted display name or inside <> does not split the entry", () => {
    expect(values({ to: '"Lovelace, Ada" <ada@example.com>, bob@example.com' })).toEqual([
      "ada@example.com",
      "bob@example.com",
    ]);
  });

  test("an escaped quote inside a quoted display name does not end it or split the entry", () => {
    expect(
      values({ to: String.raw`"Ada \", Lovelace" <ada@example.com>, bob@example.com` }),
    ).toEqual(["ada@example.com", "bob@example.com"]);
  });

  test("a repeated address is checked once", () => {
    expect(values({ to: "ada@example.com", cc: "ada@example.com" })).toEqual(["ada@example.com"]);
  });
});

// The named-address pattern before the S8786 rewrite: whitespace was matched by both the plain name
// and the `\s*` after it, so a long run of it backtracked quadratically.
const OLD_NAMED = /^(?:"(?:[^"\\]|\\.)*"|[^"<>@,;]*)\s*<([^<>]*)>$/;

describe("recipientScopeTargets named entries", () => {
  test("a named entry is read as the original pattern read it", () => {
    for (const entry of [
      "Ada <ada@example.com>",
      "Ada<ada@example.com>",
      '"Lovelace, Ada" <ada@example.com>',
      '"Ada"<ada@example.com>',
      '"Ada"   <ada@example.com>',
      '"Ada" x <ada@example.com>',
      "Ada Lovelace  \t <ada@example.com>",
      "<ada@example.com>",
      "Ada <ada@example.com> trailing",
      "Ada <a@x.com><b@x.com>",
      "Ada@home <ada@example.com>",
    ]) {
      const old = OLD_NAMED.exec(entry)?.[1]?.trim();
      const expected =
        old !== undefined && /^[^\s@<>",;:()[\]\\]+@[^\s@<>",;:()[\]\\]+$/.test(old)
          ? old
          : entry.trim();
      expect(values({ to: entry })).toEqual([expected]);
    }
  });

  test("a long run of whitespace before a failing entry is not quadratic", () => {
    const entry = `Ada${" ".repeat(50_000)}x`;
    const started = performance.now();
    expect(values({ to: entry })).toEqual([entry.trim()]);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});
