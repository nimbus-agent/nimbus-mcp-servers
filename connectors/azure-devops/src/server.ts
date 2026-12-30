import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerAzureDevopsTools } from "./tools.ts";

const { server, start } = createConnectorServer({ name: "nimbus-azure-devops" });

registerAzureDevopsTools(server);

await start();
