import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerAwsTools } from "./tools.ts";

const { server: mcp, start } = createConnectorServer({ name: "nimbus-aws" });

registerAwsTools(mcp);

await start();
