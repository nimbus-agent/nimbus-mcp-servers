import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerSentryTools } from "./tools.ts";

const { server: mcp, start } = createConnectorServer({ name: "nimbus-sentry" });

registerSentryTools(mcp);

await start();
