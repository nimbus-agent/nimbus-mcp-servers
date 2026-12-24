import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerGrafanaTools } from "./tools.ts";

const { server: mcp, start } = createConnectorServer({ name: "nimbus-grafana" });

registerGrafanaTools(mcp);

await start();
