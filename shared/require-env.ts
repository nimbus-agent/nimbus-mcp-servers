/**
 * The variables an entry point cannot start without, read together.
 *
 * Read one at a time, a connector that needs six names one per failed start, so its owner learns
 * them over six restarts. Read here, every missing one is named in the one error.
 */

function isSet(name: string): boolean {
  const value = process.env[name];
  return value !== undefined && value !== "";
}

function listOf(names: readonly string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`;
}

/**
 * The value of each named variable, keyed by name. Throws `"A is not set"`, or
 * `"A, B and C are not set"`, naming every one that is unset or empty.
 */
export function requireAllProcessEnv<const N extends readonly string[]>(
  names: N,
): { readonly [K in N[number]]: string } {
  const missing = names.filter((name) => !isSet(name));
  if (missing.length > 0) {
    throw new Error(`${listOf(missing)} ${missing.length === 1 ? "is" : "are"} not set`);
  }
  return Object.fromEntries(names.map((name) => [name, process.env[name] ?? ""])) as {
    readonly [K in N[number]]: string;
  };
}
