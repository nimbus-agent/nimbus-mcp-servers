/**
 * The version of `@nimbus-dev/connectors` this code was published as. Every connector reports it
 * as its MCP `serverInfo.version`, so a client's log says which package a tool result came from
 * (each connector used to report a hard-coded `0.1.0`).
 *
 * release-please rewrites the line below on each release (`extra-files` in
 * `release-please-config.json`); `shared/package-version.test.ts` holds it equal to `package.json`.
 * A constant, not a read of `package.json`: the gateway compiles these entry points into one
 * binary, where there is no such file beside them.
 */
export const CONNECTORS_VERSION = "0.37.3"; // x-release-please-version
