/** How the aws tools start the CLI: the environment they hand it, and a reply read as JSON. */
import { runCliJsonThrowing } from "../../../../shared/run-cli-json.ts";

export function awsEnv(): Record<string, string | undefined> {
  const e = { ...process.env } as Record<string, string | undefined>;
  const ak = process.env["AWS_ACCESS_KEY_ID"]?.trim();
  const sk = process.env["AWS_SECRET_ACCESS_KEY"]?.trim();
  const rg = process.env["AWS_DEFAULT_REGION"]?.trim();
  const profile = process.env["AWS_PROFILE"]?.trim();
  if (ak !== undefined && ak !== "") {
    e["AWS_ACCESS_KEY_ID"] = ak;
  }
  if (sk !== undefined && sk !== "") {
    e["AWS_SECRET_ACCESS_KEY"] = sk;
  }
  if (rg !== undefined && rg !== "") {
    e["AWS_DEFAULT_REGION"] = rg;
  }
  if (profile !== undefined && profile !== "") {
    e["AWS_PROFILE"] = profile;
  }
  return e;
}

export async function awsJson(args: string[]): Promise<unknown> {
  const cmd = ["aws", ...args, "--output", "json"];
  return (await runCliJsonThrowing(cmd, awsEnv())) ?? {};
}
