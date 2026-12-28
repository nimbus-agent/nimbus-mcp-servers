/** What the Prefect tests share. */

import { withEnv } from "../../../scripts/connector-tool-harness.ts";

export const API = "https://prefect.example.com/api";

/** Runs `fn` set up for Prefect Cloud: a workspace address and an API key. */
export function cloud(fn: () => Promise<void>): Promise<void> {
  return withEnv({ PREFECT_API_URL: `${API}/`, PREFECT_API_KEY: "pnu_key" }, fn);
}
