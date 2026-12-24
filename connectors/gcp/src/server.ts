import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerGcpTools } from "./tools.ts";

const { server: mcp, start } = createConnectorServer({ name: "nimbus-gcp" });

registerGcpTools(mcp);

await start();
