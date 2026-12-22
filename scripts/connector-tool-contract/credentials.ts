/** Satisfy a tool's environment one refusal at a time, and find the credential in what it sent. */

/**
 * The literal every discovered credential variable is set to, so a request can
 * be searched for it.
 *
 * Checking for a KNOWN HEADER NAME instead was the first attempt and it was
 * wrong on four connectors, in four different legitimate ways: Dagster uses
 * `Dagster-Cloud-Api-Token`, Pipedrive puts its token in the query string as
 * that API requires, and Superset's login and Wiz's OAuth exchange carry their
 * credentials in the request BODY because that is what an auth exchange is. A
 * header allowlist would have to be extended for each, and would then assert
 * nothing beyond "this name is on the list". Searching the whole request for the
 * value asserts the thing actually worth asserting: the credential reached the
 * request somehow.
 */
export const CREDENTIAL_VALUE = "test-credential";

/**
 * The two phrasings the tree uses to report unset configuration.
 *
 * `"<VAR> is not set"` is the common one; Datadog and Jenkins name a PAIR —
 * `"DD_API_KEY and DD_APP_KEY must be set"` — because either alone is useless.
 * Matching only the first phrasing made both connectors look as though they
 * demanded no credential at all, which is the opposite of true.
 */
const REFUSAL = /(?:is not set|must be set)/;
const ENV_NAME = /[A-Z][A-Z0-9_]{2,}/g;

/** The variables a refusal message names, or `[]` when it is not a refusal. */
export function missingEnvVars(message: string): string[] {
  return REFUSAL.test(message) ? (message.match(ENV_NAME) ?? []) : [];
}

/**
 * Set the environment variables a call demands, one refusal at a time, and
 * report them. Returns `undefined` when the call fails for some other reason —
 * the caller then knows the tool never got as far as needing credentials.
 */
export async function satisfyEnv(
  call: () => Promise<unknown>,
  assigned: Set<string>,
): Promise<Error | undefined> {
  for (let attempt = 0; attempt < 12; attempt++) {
    const failure = await failureOf(call);
    if (failure === undefined) {
      return undefined;
    }
    const named = missingEnvVars(failure.message).filter((name) => !assigned.has(name));
    if (named.length === 0) {
      return failure;
    }
    for (const name of named) {
      assigned.add(name);
      process.env[name] = envValue(name);
    }
  }
  return new Error("gave up satisfying the environment after 12 attempts");
}

/** What a call failed with, always as an `Error`, or `undefined` when it succeeded. */
async function failureOf(call: () => Promise<unknown>): Promise<Error | undefined> {
  try {
    await call();
    return undefined;
  } catch (err) {
    return err instanceof Error ? err : new Error(String(err));
  }
}

/** A value plausible for the variable's name — URLs must parse to be usable. */
function envValue(name: string): string {
  return /(_URL|_HOST|_BASE|_ENDPOINT|_INSTANCE)$/.test(name)
    ? "https://connector.test"
    : CREDENTIAL_VALUE;
}

/**
 * Every place a credential could legitimately be, as plain text.
 *
 * The base64 decode is not incidental: five connectors (Airflow, Greenhouse,
 * Lever, Zendesk, Ramp) authenticate with HTTP Basic, so the credential is
 * present but encoded, and a plain substring search reported all five as
 * sending no credential at all. Decoding the Basic payload is what makes the
 * assertion true of Basic auth rather than only of Bearer.
 */
export function searchable(call: {
  url: string;
  headers: Record<string, string>;
  body?: string | undefined;
}): string[] {
  const parts = [call.url, JSON.stringify(call.headers), call.body ?? ""];
  const basic = /^Basic (.+)$/.exec(call.headers["authorization"] ?? "");
  if (basic?.[1] !== undefined) {
    try {
      parts.push(Buffer.from(basic[1], "base64").toString("utf8"));
    } catch {
      // A malformed payload is simply not a place the credential is.
    }
  }
  return parts;
}

export function clearEnv(names: Iterable<string>): void {
  for (const name of names) {
    delete process.env[name];
  }
}
