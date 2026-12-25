import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { registerBigeyeTools } from "../connectors/bigeye/src/server.ts";
import { registerLookerTools } from "../connectors/looker/src/server.ts";
import { registerPrefectTools } from "../connectors/prefect/src/tools.ts";
import { registerTableauTools } from "../connectors/tableau/src/server.ts";
import {
  captureTools,
  type FetchStub,
  stubFetch,
  withEnv,
} from "../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "./connector-mode.ts";

const PAGE = "<!doctype html><html><body>Sign in</body></html>";
const URL_BASE = "https://svc.example.com";

let http: FetchStub | undefined;
beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
});
afterEach(() => {
  http?.restore();
  http = undefined;
  resetConnectorModeForTests();
});

/** A 200 sign-in page: what an expired session or a proxy answers in place of the service. */
describe("a list read answered with an HTML page names the service", () => {
  it.each([
    ["Bigeye", registerBigeyeTools, "bigeye_list", ["BIGEYE_API_KEY"], "BIGEYE_BASE_URL"],
    [
      "Looker",
      registerLookerTools,
      "looker_list",
      ["LOOKER_CLIENT_ID", "LOOKER_CLIENT_SECRET"],
      "LOOKER_BASE_URL",
    ],
    ["Prefect", registerPrefectTools, "prefect_list", ["PREFECT_API_KEY"], "PREFECT_API_URL"],
    [
      "Tableau",
      registerTableauTools,
      "tableau_list",
      ["TABLEAU_PAT_NAME", "TABLEAU_PAT_SECRET"],
      "TABLEAU_URL",
    ],
  ] as const)("%s", async (label, register, tool, secrets, baseEnv) => {
    http = stubFetch(PAGE);
    const tools = captureTools(register);
    const env = Object.fromEntries([
      [baseEnv, URL_BASE],
      ...secrets.map((name) => [name, "x"] as const),
    ]);
    await withEnv(env, async () => {
      await expect(tools.callJson(tool, {})).rejects.toThrow(
        `${label} answered with an HTML page where JSON was expected`,
      );
    });
  });
});
