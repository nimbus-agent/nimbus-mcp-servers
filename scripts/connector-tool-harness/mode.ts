/** A call made under one connector mode. */

import {
  type ConnectorMode,
  resetConnectorModeForTests,
  setConnectorMode,
} from "../../shared/connector-mode.ts";

/**
 * Run `body` with the connector mode locked to `mode`, and unlock it afterwards. In standalone mode
 * the connector's own consent kit is the gate. Not a beforeAll/afterAll pair: Bun counts a skipped
 * describe's hooks as skipped tests.
 */
export async function inMode<T>(mode: ConnectorMode, body: () => Promise<T>): Promise<T> {
  resetConnectorModeForTests();
  setConnectorMode(mode);
  try {
    return await body();
  } finally {
    resetConnectorModeForTests();
  }
}
