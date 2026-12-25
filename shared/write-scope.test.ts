import { describe, expect, test } from "bun:test";

import { parseWriteScope, scopeAllows } from "./write-scope.ts";

const KINDS = ["repo", "dataset"] as const;

describe("parseWriteScope", () => {
  test("an unset scope parses to empty", () => {
    expect(parseWriteScope(undefined, KINDS)).toEqual([]);
    expect(parseWriteScope("", KINDS)).toEqual([]);
  });

  test("parses comma-separated kind:value terms and trims whitespace", () => {
    expect(parseWriteScope(" repo:acme/api , repo:acme/web ", KINDS)).toEqual([
      { kind: "repo", value: "acme/api" },
      { kind: "repo", value: "acme/web" },
    ]);
  });

  test("keeps colons inside the value — a value may itself be qualified", () => {
    expect(parseWriteScope("dataset:proj:analytics", KINDS)).toEqual([
      { kind: "dataset", value: "proj:analytics" },
    ]);
  });

  test("an UNKNOWN kind throws — a silently unmatched rule would fail open", () => {
    expect(() => parseWriteScope("page:abc", KINDS)).toThrow(/unknown scope kind "page"/);
  });

  test("a term with no kind separator throws rather than being guessed at", () => {
    expect(() => parseWriteScope("acme/api", KINDS)).toThrow(/expected "kind:value"/);
  });

  test("an empty value throws", () => {
    expect(() => parseWriteScope("repo:", KINDS)).toThrow(/empty value/);
  });

  test("an empty term between commas, or a trailing comma, is skipped", () => {
    expect(parseWriteScope("repo:acme/api,, ,repo:acme/web,", KINDS)).toEqual([
      { kind: "repo", value: "acme/api" },
      { kind: "repo", value: "acme/web" },
    ]);
  });
});

describe("scopeAllows", () => {
  const scope = parseWriteScope("repo:acme/api", KINDS);

  test("an EMPTY scope denies everything — unset must not mean unrestricted", () => {
    expect(scopeAllows([], "repo", "acme/api")).toBe(false);
  });

  test("matches an exact kind+value pair", () => {
    expect(scopeAllows(scope, "repo", "acme/api")).toBe(true);
  });

  test("does not match a different value or a different kind", () => {
    expect(scopeAllows(scope, "repo", "acme/other")).toBe(false);
    expect(scopeAllows(scope, "dataset", "acme/api")).toBe(false);
  });

  test("on Windows the spellings of one folder match, and no other folder does", () => {
    const dirs = [{ kind: "dir", value: "C:\\infra\\Stack One" }];
    const allows = (v: string, os: NodeJS.Platform) => scopeAllows(dirs, "dir", v, os);
    for (const v of ["c:/infra/stack one", "C:\\INFRA\\Stack One\\", "C:/infra/Stack One/"]) {
      expect([v, allows(v, "win32")]).toEqual([v, true]);
      expect([v, allows(v, "linux")]).toEqual([v, false]);
    }
    for (const v of [
      "C:\\infra\\Stack One\\sub",
      "C:\\infra\\x\\..\\Stack One",
      "C:\\infra\\Stac\u212a One",
      "D:\\infra\\Stack One",
    ]) {
      expect([v, allows(v, "win32")]).toEqual([v, false]);
    }
    expect(scopeAllows([{ kind: "dir", value: "C:\\" }], "dir", "c:/", "win32")).toBe(true);
    expect(scopeAllows([{ kind: "dir", value: "C:\\" }], "dir", "C:", "win32")).toBe(false);
    expect(scopeAllows([{ kind: "repo", value: "a/B" }], "repo", "a/b", "win32")).toBe(false);
  });

  test("matching is exact, never a prefix — acme/api must not authorise acme/api-secrets", () => {
    expect(scopeAllows(scope, "repo", "acme/api-secrets")).toBe(false);
  });
});
