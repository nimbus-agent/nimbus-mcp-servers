import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerVantageTools } from "./tools.ts";

const { server, start } = createConnectorServer({ name: "nimbus-vantage" });

registerVantageTools(server);

await start();
