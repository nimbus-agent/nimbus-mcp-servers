/** What one row of the write-scope table is made of. */

import type { ConnectorRegistrar } from "../connector-tool-harness.ts";

/**
 * A collaborator any call to which fails the test: the mail and calendar connectors take their
 * clients injected, and nothing this file does may reach one.
 */
export const UNREACHABLE: never = new Proxy(
  {},
  {
    get: () => () => {
      throw new Error("a write reached its client before consent");
    },
  },
) as never;

/** One write tool, the arguments it is called with, and the scope term they must name. */
export type WriteCase = readonly [
  tool: string,
  mutates: string,
  args: Record<string, unknown>,
  target: string,
];

/** A connector's registrar and its write cases, keyed by connector id. */
export type ConnectorWrites = Readonly<
  Record<string, { readonly register: ConnectorRegistrar; readonly cases: readonly WriteCase[] }>
>;
