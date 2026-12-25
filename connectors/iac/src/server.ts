import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerIacTools } from "./tools.ts";

const { server: mcp, start } = createConnectorServer({ name: "nimbus-iac" });

registerIacTools(mcp);

await start();
