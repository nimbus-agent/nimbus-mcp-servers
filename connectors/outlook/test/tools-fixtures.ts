// Fixtures shared by the Outlook tool tests.

import {
  type CapturedTools,
  captureTools,
  withEnv,
} from "../../../scripts/connector-tool-harness.ts";
import { registerOutlookTools } from "../src/tools.ts";

export const GRAPH = "https://graph.microsoft.com/v1.0";

/** Register with MICROSOFT_OAUTH_SCOPES as given (undefined = no scope gating at all). */
export async function register(scopes: string | undefined): Promise<CapturedTools> {
  let captured: CapturedTools | undefined;
  await withEnv({ MICROSOFT_OAUTH_SCOPES: scopes }, () => {
    captured = captureTools(registerOutlookTools);
  });
  if (captured === undefined) throw new Error("registration did not run");
  return captured;
}
