/** Reading the error codes a file operation fails with. */

export function errorCode(e: unknown): string | undefined {
  if (typeof e !== "object" || e === null || !("code" in e)) return undefined;
  return typeof e.code === "string" ? e.code : undefined;
}

/** Whether an error says the file is no longer there: ESTALE is NFS's word for it. */
export function isGone(e: unknown): boolean {
  const code = errorCode(e);
  return code === "ENOENT" || code === "ESTALE";
}
