/** Running the aws CLI for CloudFormation and reading its replies. */

import { runCliCode } from "../../../../shared/run-cli-json.ts";

// ---------------------------------------------------------------------------
// CloudFormation

/** The aws CLI's environment: the operator's, plus UTF-8 for the template file it reads. */
export function awsEnv(): Record<string, string | undefined> {
  // The file is UTF-8. Left to itself the CLI reads it in the locale's encoding, and on a
  // Windows machine using cp1252 a template holding "Á" fails to decode while one holding
  // "é" deploys as "Ã©". AWS CLI v2 reads AWS_CLI_FILE_ENCODING and ignores PYTHONUTF8; v1,
  // plain Python, reads PYTHONUTF8 and ignores the other. Both are set.
  return { ...process.env, AWS_CLI_FILE_ENCODING: "UTF-8", PYTHONUTF8: "1" };
}

/** Run an aws command; any non-zero exit throws the one failure message. Resolves to stdout. */
export async function awsOk(argv: readonly string[]): Promise<string> {
  const r = await runCliCode(["aws", ...argv], awsEnv());
  if (r.code !== 0) {
    throw new Error(`aws exited ${String(r.code)}: ${r.stderr.slice(0, 500)}`);
  }
  return r.stdout;
}

export function parseObject(text: string, what: string): Record<string, unknown> {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    throw new Error(`invalid JSON from aws ${what}`);
  }
  if (typeof v !== "object" || v === null || Array.isArray(v)) {
    throw new Error(`unexpected reply from aws ${what}`);
  }
  return v as Record<string, unknown>;
}

export function str(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

export function stringList(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}
