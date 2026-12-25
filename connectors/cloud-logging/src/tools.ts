import { z } from "zod";
import {
  cliArg,
  createCliJsonRunner,
  gcloudProjectArgs,
  isRecord,
  strField,
} from "../../../shared/cli-json-kit.ts";
import { mcpJsonResult as jsonResult } from "../../../shared/mcp-tool-kit.ts";
import { nimbusSpawn } from "../../../shared/nimbus-spawn.ts";
import type { ZodToolRegistrar } from "../../../shared/run-read-only-mcp-connector.ts";

/**
 * GCP Cloud Logging (Tier-3, no-row-data) MCP tool surface. ALL tools index log
 * routing SINK configuration metadata only (sink name, destination, filter
 * expression, description, disabled flag, create/update timestamps). NONE read
 * log ENTRIES / row data — there is NO `gcloud logging read`, NO
 * `gcloud logging entries list`, NO tail. The names are introspected by the
 * `assertNoRowDataTools` contract test, so they must never contain a row-data
 * segment (read/entries/events/query/results/scan/tail/…). (`read` is not a
 * denylisted segment, but the commands the tools shell out to are sinks-only.)
 */
export const CLOUD_LOGGING_TOOL_NAMES = [
  "cloud_logging_list",
  "cloud_logging_get",
  "cloud_logging_search",
] as const;

function asArray(parsed: unknown): unknown[] {
  return Array.isArray(parsed) ? parsed : [];
}

/**
 * Run `gcloud logging <args> --format json` and parse stdout. gcloud signs in
 * with its own credentials (`gcloud auth login`, or the file
 * `CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE` names); it does not read
 * `GOOGLE_APPLICATION_CREDENTIALS` for that. Throws on non-zero exit.
 */
const gcloudLogging = createCliJsonRunner(
  {
    argv: (args) => ["gcloud", "logging", ...args, ...gcloudProjectArgs(), "--format", "json"],
    label: "gcloud logging",
    emptyResult: [],
  },
  nimbusSpawn,
);

function sinkMatches(entry: unknown, q: string): boolean {
  if (!isRecord(entry)) {
    return false;
  }
  const needle = q.toLowerCase();
  return (
    strField(entry, "name").toLowerCase().includes(needle) ||
    strField(entry, "filter").toLowerCase().includes(needle) ||
    strField(entry, "destination").toLowerCase().includes(needle)
  );
}

/**
 * Register the read-only, metadata-only Cloud Logging tools onto the given
 * registrar. Shared between `server.ts` (live) and the contract test
 * (introspection).
 */
export function registerCloudLoggingTools(reg: ZodToolRegistrar): void {
  reg(
    "cloud_logging_list",
    "List GCP Cloud Logging routing SINKS — METADATA ONLY (`gcloud logging sinks list`). Each entry carries `name`, `destination`, `filter`, `description`, `disabled`, `createTime`, and `updateTime`. Never reads log-entry contents / row data.",
    z.object({}),
    async () => {
      return jsonResult(asArray(await gcloudLogging(["sinks", "list"])));
    },
  );

  reg(
    "cloud_logging_get",
    "Fetch one Cloud Logging routing sink's configuration METADATA (`gcloud logging sinks describe <sink>`). Returns the sink's `name`, `destination`, `filter`, `description`, `disabled` flag, and create/update timestamps. No log-entry contents are returned — metadata only.",
    z.object({
      // A bare positional to `gcloud logging sinks describe`, so it is refused here, at the
      // schema, if gcloud would misread it: a value starting with "-" would be parsed as a flag.
      sinkName: cliArg,
    }),
    async (p) => {
      return jsonResult(await gcloudLogging(["sinks", "describe", p.sinkName]));
    },
  );

  reg(
    "cloud_logging_search",
    "Substring search over Cloud Logging routing SINK names, filters, and destinations (case-insensitive) — METADATA ONLY. Returns a `{ matches: [...] }` envelope of `gcloud logging sinks list` metadata entries matching the query. Never reads log-entry contents / row data.",
    z.object({
      query: z.string().min(1),
    }),
    async (p) => {
      const sinks = asArray(await gcloudLogging(["sinks", "list"]));
      const matches = sinks.filter((s) => sinkMatches(s, p.query));
      return jsonResult({ matches });
    },
  );
}
