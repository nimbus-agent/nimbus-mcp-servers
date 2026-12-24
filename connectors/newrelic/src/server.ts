import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerNewrelicTools } from "./tools.ts";

const { server: mcp, start } = createConnectorServer({ name: "nimbus-newrelic" });

registerNewrelicTools(mcp);

await start();
