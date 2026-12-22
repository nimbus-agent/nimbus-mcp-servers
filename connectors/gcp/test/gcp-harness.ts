/**
 * Shared by the gcp cost tool tests: a real service-account key file (made for the run, in a temp
 * directory), a stubbed Google (token host and APIs), and a tool call that always runs with that key
 * set, so no test can fall back to the real gcloud.
 */

import { afterAll, afterEach, beforeAll, beforeEach } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
import { registerGcpTools } from "../src/tools.ts";

export const ACCT = "01A2B3-C4D5E6-F7A8B9";
export const PROJECT = "my-project";
export const TABLE = `${PROJECT}.billing.gcp_billing_export_v1_01A2B3_C4D5E6_F7A8B9`;
export const BQ = "https://bigquery.googleapis.com/bigquery/v2";
export const BUDGETS = "https://billingbudgets.googleapis.com/v1";
export const RECOMMENDER = "https://recommender.googleapis.com/v1";
const TOKEN_URL = "https://oauth2.googleapis.com/token";

let http: FetchStub | undefined;
let keyDir = "";
let keyPath = "";

/** Answer the token request, then hand every API request to `api`. */
export function google(api: (req: RecordedRequest) => StubReply | undefined): FetchStub {
  http?.restore();
  http = stubFetch((req) =>
    req.url === TOKEN_URL ? JSON.stringify({ access_token: "tok", expires_in: 3600 }) : api(req),
  );
  return http;
}

export const apiCalls = (stub: FetchStub): RecordedRequest[] =>
  stub.calls.filter((c) => c.url !== TOKEN_URL);

/** The key file's environment; valid only inside a test (made in beforeAll). */
export const keyEnv = (): Record<string, string> => ({ GOOGLE_APPLICATION_CREDENTIALS: keyPath });

/** The text of a tool's result, or the message of the error it threw. */
export async function text(
  call: () => Promise<{ content: ReadonlyArray<{ text?: string }> }>,
): Promise<string> {
  try {
    const r = await withEnv(keyEnv(), call);
    return r.content.map((c) => c.text ?? "").join("");
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

async function writeKeyFile(): Promise<void> {
  const pair = (await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const der = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
  const lines = btoa(String.fromCodePoint(...der)).match(/.{1,64}/g) ?? [];
  keyDir = mkdtempSync(join(tmpdir(), "nimbus-gcp-key-"));
  keyPath = join(keyDir, "key.json");
  writeFileSync(
    keyPath,
    JSON.stringify({
      type: "service_account",
      private_key: ["-----BEGIN PRIVATE KEY-----", ...lines, "-----END PRIVATE KEY-----", ""].join(
        "\n",
      ),
      client_email: `bot@${PROJECT}.iam.gserviceaccount.com`,
      token_uri: TOKEN_URL,
    }),
  );
}

/**
 * The tools, captured fresh for each test after `enterGatewayMode` runs. The caller sets the mode:
 * only a test file or the entry point may (the consent audit's mode-setter rule).
 */
export function useGcpTools(enterGatewayMode: () => void): { readonly tools: () => CapturedTools } {
  let tools: CapturedTools | undefined;
  beforeAll(writeKeyFile);
  afterAll(() => {
    if (keyDir !== "") rmSync(keyDir, { recursive: true, force: true });
  });
  beforeEach(() => {
    resetConnectorModeForTests();
    enterGatewayMode();
    tools = captureTools(registerGcpTools);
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
