/** Values the IMAP kit and adapter tests share. */

import type { ImapEndpointConfig } from "../shared/imapflow-adapter.ts";

export function fmtAddr(a: { readonly name?: string; readonly address?: string }): string {
  const addr = a.address ?? "";
  if (a.name !== undefined && a.name !== "") {
    return addr === "" ? a.name : `${a.name} <${addr}>`;
  }
  return addr;
}

export const imapConfig: ImapEndpointConfig = {
  host: "imap.example.test",
  port: 993,
  user: "u@example.test",
  pass: "secret",
  secure: true,
};

export type PrototypeMethod = (
  this: Record<string, unknown>,
  ...args: unknown[]
) => Promise<unknown>;

/** Replace `names` on `proto` with `impl`, run `fn`, and put the originals back. */
export async function patched(
  proto: object,
  impl: Record<string, PrototypeMethod>,
  fn: () => Promise<void>,
): Promise<void> {
  const target = proto as Record<string, unknown>;
  const saved = new Map(Object.keys(impl).map((name) => [name, target[name]]));
  Object.assign(target, impl);
  try {
    await fn();
  } finally {
    for (const [name, original] of saved) target[name] = original;
  }
}
