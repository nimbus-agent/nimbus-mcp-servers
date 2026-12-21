/**
 * Shared by the azure cost tool tests: a stubbed Azure (token host and ARM), and a tool call that
 * always runs with the service principal set, so no test can fall back to the real az.
 */
import { afterEach, beforeEach } from "bun:test";
import {
  type CapturedTools,
  captureTools,
  type FetchStub,
  type RecordedRequest,
  type StubReply,
  stubFetch,
  withEnv,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests } from "../../../shared/connector-mode.ts";
import { registerAzureTools } from "../src/tools.ts";

export const SUB = "00000000-0000-0000-0000-000000000000";
export const SCOPE = `/subscriptions/${SUB}`;
export const ARM = "https://management.azure.com";
export const SP = {
  AZURE_TENANT_ID: "11111111-1111-1111-1111-111111111111",
  AZURE_CLIENT_ID: "client",
  AZURE_CLIENT_SECRET: "secret-never-shown",
};

let http: FetchStub | undefined;

/** Answer the token request, then hand every ARM request to `arm`. */
export function azure(arm: (req: RecordedRequest) => StubReply | undefined): FetchStub {
  http?.restore();
  http = stubFetch((req) =>
    req.url.startsWith("https://login.microsoftonline.com/")
      ? JSON.stringify({ access_token: "tok", expires_in: 3600 })
      : arm(req),
  );
  return http;
}

export const armCalls = (stub: FetchStub): RecordedRequest[] =>
  stub.calls.filter((c) => c.url.startsWith(`${ARM}/`));

/** The text of a tool's result, or the message of the error it threw. */
export async function text(
  call: () => Promise<{ content: ReadonlyArray<{ text?: string }> }>,
): Promise<string> {
  try {
    const r = await withEnv(SP, call);
    return r.content.map((c) => c.text ?? "").join("");
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/** Fresh gateway-mode tools before each test; the fetch stub put back after. */
/**
 * The tools, captured fresh for each test after `enterGatewayMode` runs. The caller sets the mode:
 * only a test file or the entry point may (the consent audit's mode-setter rule).
 */
export function useAzureTools(enterGatewayMode: () => void): {
  readonly tools: () => CapturedTools;
} {
  let tools: CapturedTools | undefined;
  beforeEach(() => {
    resetConnectorModeForTests();
    enterGatewayMode();
    tools = captureTools(registerAzureTools);
  });
  afterEach(() => {
    http?.restore();
    http = undefined;
    resetConnectorModeForTests();
  });
  return {
    tools: () => {
      if (tools === undefined) throw new Error("tools are captured in beforeEach");
      return tools;
    },
  };
}
