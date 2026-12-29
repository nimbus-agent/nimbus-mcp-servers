/** Values the IMAP kit and adapter tests share. */

import id from "imapflow/lib/commands/id";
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

/**
 * The fields a real `ImapFlow` tells the mail server about this computer. The library's own ID
 * command runs, on a connection that only records what it is given.
 */
export async function idFieldsSent(client: Record<string, unknown>): Promise<string[]> {
  const fields: string[] = [];
  const connection = {
    capabilities: new Map([["ID", true]]),
    exec: (_command: string, [pairs]: [string[]]) => {
      fields.push(...pairs.filter((_, i) => i % 2 === 0));
      return Promise.resolve({ next: (): undefined => undefined });
    },
  };
  client["run"] = (_command: string, info: never) => id(connection as never, info);
  await (client as unknown as { requestId(): Promise<unknown> }).requestId();
  return fields;
}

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
