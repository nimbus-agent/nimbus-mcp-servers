import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerAzureTools } from "./tools.ts";

const { server: mcp, start } = createConnectorServer({ name: "nimbus-azure" });

registerAzureTools(mcp);

await start();
