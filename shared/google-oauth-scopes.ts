/** The OAuth scopes the Nimbus gateway says a Google token holds, passed to a connector at spawn. */

/** The scopes in `GOOGLE_OAUTH_SCOPES`, or `undefined` when it is unset or blank. */
export function parseGoogleOAuthScopesFromEnv(): string[] | undefined {
  const raw = process.env["GOOGLE_OAUTH_SCOPES"];
  if (raw === undefined) return undefined;
  const parts = raw.split(/\s+/).filter((s) => s.length > 0);
  return parts.length === 0 ? undefined : parts;
}
