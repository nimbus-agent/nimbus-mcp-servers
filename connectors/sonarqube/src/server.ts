import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerSonarqubeTools } from "./tools.ts";

const { server, start } = createConnectorServer({ name: "nimbus-sonarqube" });

registerSonarqubeTools(server);

await start();
