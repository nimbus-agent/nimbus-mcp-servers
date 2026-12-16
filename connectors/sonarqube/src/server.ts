import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerSonarqubeTools } from "./tools.ts";

const { server, start } = createConnectorServer({ name: "nimbus-sonarqube", version: "0.1.0" });

registerSonarqubeTools(server);

await start();
