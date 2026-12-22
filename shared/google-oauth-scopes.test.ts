import { afterEach, describe, expect, test } from "bun:test";
import { parseGoogleOAuthScopesFromEnv } from "./google-oauth-scopes.ts";

const before = process.env["GOOGLE_OAUTH_SCOPES"];

afterEach(() => {
  if (before === undefined) delete process.env["GOOGLE_OAUTH_SCOPES"];
  else process.env["GOOGLE_OAUTH_SCOPES"] = before;
});

describe("parseGoogleOAuthScopesFromEnv", () => {
  test("unset and blank both read as unknown", () => {
    delete process.env["GOOGLE_OAUTH_SCOPES"];
    expect(parseGoogleOAuthScopesFromEnv()).toBeUndefined();
    process.env["GOOGLE_OAUTH_SCOPES"] = "  \n ";
    expect(parseGoogleOAuthScopesFromEnv()).toBeUndefined();
  });

  test("splits on any whitespace and drops the empty pieces", () => {
    process.env["GOOGLE_OAUTH_SCOPES"] = " a.read\t b.write\n";
    expect(parseGoogleOAuthScopesFromEnv()).toEqual(["a.read", "b.write"]);
  });
});
