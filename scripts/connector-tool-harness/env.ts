/** Environment variables set for the length of one call. */

/**
 * Set environment variables for the duration of `fn`, restoring exactly what was
 * there before — including restoring "absent" as absent rather than as `""`,
 * which is what a naive save/restore gets wrong and which matters here because
 * every connector treats empty and unset identically. Resolves to what `fn`
 * returned.
 */
export async function withEnv<T>(
  env: Record<string, string | undefined>,
  fn: () => Promise<T> | T,
): Promise<T> {
  const saved = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(env)) {
    saved.set(key, process.env[key]);
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  try {
    return await fn();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
}
