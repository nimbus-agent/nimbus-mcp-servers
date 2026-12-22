/** What every CloudZero write shares: its idempotency key and the unconfirmed-reply error. */

/** A fresh `cloudzero-idempotency-key`: CloudZero asks for one on every write. */
export function idempotency(): Record<string, string> {
  return { "cloudzero-idempotency-key": crypto.randomUUID() };
}

/** The error for a write whose reply does not confirm it: it was sent, so a retry may repeat it. */
export function unconfirmed(what: string): Error {
  return new Error(
    `CloudZero's reply did not confirm ${what}; the change was sent, read it back before retrying`,
  );
}
