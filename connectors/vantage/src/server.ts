import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerVantageTools } from "./tools.ts";

const { server, start } = createConnectorServer({ name: "nimbus-vantage", version: "0.1.0" });

registerVantageTools(server);

await start();
