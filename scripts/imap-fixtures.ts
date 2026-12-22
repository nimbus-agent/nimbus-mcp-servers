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
