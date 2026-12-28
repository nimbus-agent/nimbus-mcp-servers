/** The error of a promise that must fail. Loaded by plain scripts too, so nothing of `bun:test`. */

/** What `p` rejects with; throws when it resolves. */
export async function caught(p: Promise<unknown>): Promise<Error> {
  try {
    await p;
  } catch (e) {
    return e as Error;
  }
  throw new Error("expected a throw");
}

/** The `Error` `p` rejects with; throws when it resolves or rejects with anything else. */
export async function errorOf(p: Promise<unknown>): Promise<Error> {
  const e: unknown = await caught(p);
  if (!(e instanceof Error)) throw new Error(`expected an Error, got ${String(e)}`);
  return e;
}
