/** What the calendar tools are configured with, and the write scope they ask for. */

// ---------------------------------------------------------------------------
// Config shape (calendar subsection)
// ---------------------------------------------------------------------------

export interface CalendarToolConfig {
  readonly include?: readonly string[];
  readonly exclude?: readonly string[];
  /** Maximum events returned across all calendars (default: 200). */
  readonly maxInstances?: number;
}

export const DEFAULT_MAX_INSTANCES = 200;

/**
 * The apple connector's ONE write-scope configuration, for its mail and calendar writes alike.
 *
 * Both read NIMBUS_MCP_APPLE_WRITE_SCOPE, and the consent kit refuses at startup a scope term
 * whose kind its registrar did not declare. They used to be built by two registrars declaring one
 * kind each, so every non-empty scope was fatal: a `recipient:` term crashed the calendar
 * registrar and a `calendar:` term the mail one, leaving standalone apple unable to enable any
 * write at all. One registrar declaring both kinds also gives the connector one write budget,
 * where two had silently doubled it.
 */
export const APPLE_WRITE_SCOPE = {
  connector: "apple",
  scopeEnv: "NIMBUS_MCP_APPLE_WRITE_SCOPE",
  scopeKinds: ["recipient", "calendar"],
} as const;
